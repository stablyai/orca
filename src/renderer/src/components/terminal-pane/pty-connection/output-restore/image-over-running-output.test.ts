import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import * as inlineImages from '@/lib/pane-manager/terminal-rendering/pane-inline-images'
import { createTerminalStructuralReplayCoordinator } from '@/lib/pane-manager/terminal-replay/terminal-structural-replay-coordinator'
import { LEAVE_SEQUENCE } from '#shared/terminal/output/terminal-covered-output-signals'
import { openEscapeOf } from '#shared/terminal/output/unread-terminal-output'
import { PANE_TERMINAL_WINDOW_OPTIONS } from '@/lib/pane-manager/pane-terminal-options'
import { TerminalIdleCursorReset } from '../../emulation/terminal-idle-cursor-reset'
import { createPtyOutputProcessor } from '../../pty-transport/output/pty-output-processor'
import { bindWritePtyOutputToXterm } from '../output/write-pty-output-to-xterm'
import { bindHiddenGraphicsDelivery } from '../output/hidden-graphics-delivery'
import { RendererOrderedSequence } from '../output/renderer-ordered-sequence'
import {
  bindHiddenRendererQueryAdmission,
  bindHiddenStartupRendererQueryWrite
} from '../output/hidden-startup-renderer-query-write'
import { installPaneCapabilityReplies } from '../emulation/pane-capability-replies'
import { stub8x16PixelCell } from '../test-fixtures/pty-connection-test-pixel-cell'
import { bindDeferredColdRestoreAndSnapshot } from '../deferred-cold-restore-and-snapshot'
import { createRemotePane } from './hidden-output-restore-pane-fixture'
import { PaneUnwrittenOutput } from './pane-unwritten-output'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const COPY = '\x1b]52;c;aGk=\x07'
const FOLDER = '\x1b]7;file://h/new\x07'
const STATUS = '\x1b]9999;{"state":"working"}\x07'

/**
 * Plays a program's output into a pane with a real terminal. `output` is cut into blocks at each
 * `|`, and steps name such a cut: `print 1` delivers what is before the first.
 */
async function play(output: string, steps: string) {
  const cuts = [0]
  const text = output.replace(/\|/g, (_mark, at: number) => {
    cuts.push(at - cuts.length + 1)
    return ''
  })
  cuts.push(text.length)
  const requests: ((snapshot: unknown) => void)[] = []
  const { session } = createRemotePane(() => new Promise((resolve) => requests.push(resolve)))
  const terminal = new Terminal({
    cols: 80,
    rows: 24,
    allowProposedApi: true,
    windowOptions: PANE_TERMINAL_WINDOW_OPTIONS
  })
  stub8x16PixelCell(terminal)
  const signals: string[] = []
  for (const code of [7, 11, 52]) {
    terminal.parser.registerOscHandler(code, (data) => signals.push(data) > 0)
  }
  const answer = (): boolean => signals.push('answer') > 0
  terminal.onData(answer)
  Object.assign(session, {
    pane: { id: 1, terminal },
    deps: {
      ...session.deps,
      isVisibleRef: { current: true },
      replayingPanesRef: { current: new Map() }
    },
    structuralReplayCoordinator: createTerminalStructuralReplayCoordinator(terminal),
    idleCursorReset: new TerminalIdleCursorReset(),
    inputEchoDelay: { samples: [], pendingInputAt: null },
    gridDriftProbe: { schedule: () => {} },
    kittyKeyboardModes: { isAlternateScreen: false, snapshotFlags: 0, scan: () => {} },
    lastTerminalInputAt: 0,
    synchronizedForegroundMarkerTail: '',
    scheduleReattachIdleAgentCursorReset: () => {},
    shouldPreserveAgentReattachModes: () => false,
    isLatencySensitiveForegroundOutput: () => false,
    beforeTerminalOutputWrite: () => {},
    sendDesktopQueryReplyImmediate: answer,
    shouldAnswerPaneOscColorQueries: () => false,
    runtimeEnvironmentId: null,
    isNativeWindowsConpty: false,
    shouldSnapshotHiddenCodexOutput: false,
    remoteOutputGatedPtyId: null,
    syncHiddenRendererPtyDelivery: () => {},
    requestRemoteProgramRedraw: (why: string) => void signals.push(why),
    writeAbandonedRestoreGap: () => {}
  })
  session.rendererSequence = new RendererOrderedSequence(session)
  bindDeferredColdRestoreAndSnapshot(session)
  bindWritePtyOutputToXterm(session)
  bindHiddenStartupRendererQueryWrite(session)
  bindHiddenRendererQueryAdmission(session)
  installPaneCapabilityReplies(session)
  const graphics = bindHiddenGraphicsDelivery(session)
  const processor = createPtyOutputProcessor({})
  const callbacks = { onData: session.dataCallback, onReplayData: session.replayDataCallback }
  const imageAt = (seq: number) => {
    const shown = text.slice(0, seq)
    // oxlint-disable-next-line no-control-regex -- an image holds text only
    const data = shown.replace(/\x1b(?:\[[\d;]*[a-z]?|\][^\x07\x1b]*(?:\x07|\x1b\\?)?)?/g, '')
    return {
      data: `\x1b[2J\x1b[H${data.replace(/[\ud800-\udbff]$/, '')}`,
      escape: openEscapeOf(shown)
    }
  }
  const write = terminal.write.bind(terminal)
  let from = 0
  for (const step of steps.split(', ')) {
    const [action, cut] = step.split(' ')
    const seq = cuts[Number(cut)]
    if (action === 'print') {
      const block = text.slice(from, seq)
      processor.processData(block, callbacks, {}, { seq, rawLength: block.length })
      from = seq
    } else if (action === 'lose') {
      from = seq
    } else if (action === 'signals') {
      // What the host sends in place of output that its image shows.
      // oxlint-disable-next-line no-control-regex -- terminal control sequences
      const kept = text.slice(from, seq).match(/\x1b\][^\x07]*\x07/g) ?? []
      const data = `\x18\x1b^\x1b\\${kept.join('')}`
      processor.processData(data, callbacks, {}, { rawLength: data.length, coveredOutput: 'text' })
      from = seq
    } else if (action === 'dropped') {
      // The local host drops output, and sends the queries in it.
      processor.processData('\x1b[>c', callbacks, {}, { droppedOutput: true, rawLength: 4 })
    } else if (action === 'query') {
      processor.processData('\x1b[c', callbacks, {}, {})
    } else if (action === 'image' || action === 'oldimage') {
      const { data, escape } = imageAt(seq)
      processor.processData(data, callbacks, {
        replayingBufferedData: true,
        snapshotSeq: seq,
        ...(action === 'image' ? { pendingEscapeTailAnsi: escape } : {})
      })
    } else if (action === 'hide' || action === 'show') {
      session.deps.isVisibleRef.current = action === 'show'
      graphics.sync(session.transport.getPtyId(), action === 'hide', true, false)
      session.requestHiddenOutputRestoreIfNeeded()
    } else if (action === 'codex') {
      Object.assign(session, { shouldSnapshotHiddenCodexOutput: true })
    } else if (action === 'gap') {
      session.markHiddenOutputRestoreAfterGap()
    } else if (action === 'ask') {
      session.markHiddenOutputRestoreNeeded()
    } else if (action === 'answer') {
      const { data, escape } = imageAt(seq)
      requests.shift()?.({ data, cols: 80, rows: 24, seq, pendingEscapeTailAnsi: escape })
    } else if (action === 'stall') {
      terminal.write = (data, parsed) => void setTimeout(() => write(data, parsed), 2_000)
    } else if (action === 'exit') {
      const ptyId = session.transport.getPtyId()
      session.transport.getPtyId = () => null
      session.handledExitPtyId = ptyId
      session.writeHeldOutputOfEndedPty(ptyId ?? '')
    } else {
      await vi.advanceTimersByTimeAsync(action === 'pause' ? 1_000 : 100)
    }
  }
  await vi.advanceTimersByTimeAsync(60_000)
  const screen = terminal.buffer.active.getLine(0)?.translateToString(true)
  terminal.dispose()
  return [screen, ...signals]
}

const copied = 'c;aGk='
const folder = 'file://h/new'
it.each([
  ['a color', 'o|ne\x1b[3|1mtwo', ['onetwo']],
  ['a character', 'o|ne\ud83d|\ude00two', ['one\u{1f600}two']],
  ['a clipboard write', `o|ne${COPY.slice(0, 9)}|${COPY.slice(9)}two`, ['onetwo', copied]],
  [
    'a long clipboard write',
    `o|ne\x1b]52;c;${'aGk='.repeat(1_100)}|aGk=\x07two`,
    ['onetwo', `c;${'aGk='.repeat(1_101)}`]
  ],
  ['the end of a folder', 'o|ne\x1b]7;file://h/new\x1b|\\two', ['onetwo', folder]],
  ['a status report', `o|ne${STATUS.slice(0, 15)}|${STATUS.slice(15)}two`, ['onetwo']],
  ['nothing behind a status report', `o|${STATUS}ne|two`, ['onetwo']],
  ['a link', 'o|ne\x1b]8;;https://exa|mple\x07two', ['onetwo']]
])('goes on inside %s that an image ends in', async (_what, output, expected) => {
  for (const steps of [
    'image 2, wait, print 3',
    'image 2, print 3',
    'oldimage 2, wait, print 3',
    'oldimage 2, print 3',
    'image 2, print 3, exit',
    'oldimage 2, print 3, exit',
    'ask, answer 2, wait, print 3',
    'ask, print 3, answer 2',
    'ask, print 2, print 3, answer 2',
    'ask, print 2, image 2, answer 2, wait, print 3',
    'print 2, ask, print 3, answer 3',
    'print 2, wait, image 2, wait, print 3',
    'print 2, wait, ask, print 3, wait, answer 3'
  ]) {
    if (/\bprint 2/.test(steps) && /\ud83d\|/.test(output)) {
      continue // No host cuts a block inside a character.
    }
    expect([steps, ...(await play(output, `print 1, ${steps}`))]).toEqual([steps, ...expected])
  }
})

it.each([
  ['at the end of the output behind a loss', 'lose 2, print 3, image 3, wait, print 4'],
  [
    'where output that comes later ends',
    'lose 2, gap, answer 3, wait, print 3, wait, print 4, print 5'
  ],
  ['before another loss', 'lose 2, gap, print 3, answer 3, lose 4, gap, print 5, image 5, wait']
])('prints no rest of a string that an image ends in %s', async (_what, steps) => {
  const output = `o|ne${COPY.slice(0, 9)}|aGk=|aGk=|aGk=|${COPY.slice(9)}two`

  expect((await play(output, `print 1, ${steps}, print 6`))[0]).toBe('onetwo')
})

const OLD_FOLDER = FOLDER.replace('new', 'old')
const FULL = '\x1b[m'.repeat(200_000)
it.each([
  ['in the order it was made', `o|ne${COPY}${FOLDER}|two`, [copied, folder]],
  ['when the output before it ends inside a color', `o\x1b[3|1mne${COPY}|two`, [copied]],
  ['when it began in output that is on screen', `o\x1b]52;c;a|Gk=\x07ne|two`, [copied]],
  ['when a link follows it', `o|ne${COPY}\x1b]8;;https://exa|mple\x07two`, [copied]],
  ['when half a clipboard write follows it', `o|ne${COPY}\x1b]5|2;c;aGk=\x07two`, [copied, copied]],
  ['before a newer one', `o|ne${OLD_FOLDER}|${FOLDER}two`, ['file://h/old', folder]],
  ['when a status report came before it', `o|${STATUS}ne${COPY}|two`, [copied]],
  ['when it is a query', `o|${STATUS}ne\x1b[c|two`, ['answer']]
])('keeps a signal in output that an image shows, %s', async (_how, output, signals) => {
  for (const steps of [
    'ask, print 2, answer 2, print 3',
    'ask, print 2, print 3, answer 2',
    'ask, print 3, answer 2',
    'ask, print 2, wait, answer 2, wait, print 3',
    'ask, print 2, image 2, print 3, wait, answer 3',
    'ask, print 2, image 2, wait, answer 2, print 3',
    'image 1, print 2, image 2, print 3',
    'image 1, print 3, image 2',
    'oldimage 1, print 2, oldimage 2, print 3',
    'image 2, print 3',
    'oldimage 2, wait, print 3',
    'stall, ask, print 2, answer 2, print 3',
    'stall, ask, print 2, answer 2, pause, print 3',
    'stall, image 1, print 2, image 2, print 3',
    'print 2, image 2, print 3'
  ]) {
    const played = await play(output, `print 1, ${steps}`)
    expect([steps, ...played]).toEqual([steps, 'onetwo', ...signals])
  }
})

it.each([
  [
    'writes no clipboard from both sides of a gap',
    'o|ne\x1b]52;c;aG|k=|x\x07',
    'print 1, image 1, print 2, lose 3, print 4, image 4',
    ['one']
  ],
  [
    'writes no clipboard that a query of dropped output cuts',
    'o|ne\x1b]52;c;aGk=|aGk=\x07two|',
    'print 1, print 2, dropped, wait, answer 3',
    ['onetwo', 'answer']
  ],
  [
    'goes on inside a color when the output behind the image came first',
    'o|ne\x1b[3|1mtwo',
    'print 1, ask, lose 2, print 3, answer 2',
    ['onetwo']
  ],
  [
    'writes the clipboard once when one image ends inside the write and the next behind it',
    'o|ne\x1b]52;c;|aGk=\x07|two',
    'print 1, image 1, print 2, image 2, wait, ask, print 3, answer 3, wait, print 4',
    ['onetwo', copied]
  ],
  [
    'keeps a clipboard write that the terminal had not read yet',
    `o|ne${COPY}\x1b[3|1mtwo`,
    'print 1, print 2, ask, answer 2, print 3',
    ['onetwo', copied]
  ],
  [
    'sets no color that is older than the image',
    `o|ne\x1b]11;#000000\x07${COPY}|two`,
    'print 1, ask, print 2, answer 2, print 3',
    ['onetwo', copied]
  ],
  [
    'cuts output whose first character was held back',
    `o|ne\x1b|[0m|two${COPY}|`,
    'print 1, print 2, ask, print 4, answer 3',
    ['onetwo', copied]
  ],
  [
    'answers a query whose first character was held back',
    'o|ne\x1b|[c|two',
    'print 1, print 2, ask, print 3, print 4, answer 3',
    ['onetwo', 'answer']
  ],
  [
    'answers once when the queue drops a query in a block that an image cuts',
    `o|ne|\x1b[ctwo|${FULL}|`,
    'print 1, ask, oldimage 2, print 3, print 4, answer 4, wait, answer 4',
    ['onetwo', 'answer']
  ],
  [
    'answers once when the queue drops the query',
    `o|ne\x1b[c|${FULL}|two`,
    'print 1, ask, print 2, print 3, print 4, answer 3, wait, answer 3',
    ['onetwo', 'answer']
  ],
  [
    'answers a query whose start came behind the image that shows it',
    'o|n|e\x1b[|c|two',
    'print 1, ask, wait, print 2, image 3, print 3, answer 3, image 4, print 4, print 5',
    ['onetwo', 'answer']
  ],
  [
    'answers a query in output that a hidden pane drops',
    'o|ne\x1b[c|two',
    'print 1, ask, hide, print 2, show, answer 2, pause, answer 2, pause, print 3',
    ['onetwo', 'answer']
  ],
  [
    'answers a query once when a hidden pane writes its output later',
    'o|n|e\x1b[c|two',
    'print 1, ask, answer 1, pause, hide, lose 2, print 3, show, answer 2, pause, answer 2, pause, print 4',
    ['onetwo', 'answer']
  ],
  [
    'answers a query behind an image that ends in a color',
    'o|ne\x1b[3|1mtwo',
    'print 1, image 2, query, wait, print 3',
    ['onetwo', 'answer']
  ],
  [
    'answers a query that the terminal reads while an image waits behind it',
    'o|ne\x1b[c|two',
    'print 1, wait, stall, print 2, image 2, print 3',
    ['onetwo', 'answer']
  ],
  [
    'answers a query once when a hidden agent pane gets its end after the image that shows it',
    'o|ne\x1b[1|4tx|two',
    'print 1, codex, hide, print 2, show, answer 3, wait, print 3, print 4',
    ['onextwo', 'answer']
  ],
  [
    'answers a query once when a hidden agent pane gets its end while the image is painted',
    'o|ne\x1b[1|4t|two',
    'print 1, codex, hide, print 2, show, image 3, print 3, answer 3, wait, print 4',
    ['onetwo', 'answer']
  ],
  [
    'goes on behind signals in place of output',
    `o|ne${COPY}\x1b[3|1mtwo`,
    'print 1, image 1, signals 2, image 2, wait, print 3',
    ['onetwo', copied]
  ],
  [
    'goes on behind signals that come after their image',
    `o|ne${COPY}\x1b[3|1mtwo`,
    'print 1, image 2, wait, signals 2, print 3',
    ['onetwo', copied]
  ],
  [
    'goes on behind signals older than the image',
    `o|ne${COPY}\x1b[3|1mtwo\x1b[|0mend`,
    'print 1, ask, signals 2, answer 3, wait, print 4',
    ['onetwoend', copied]
  ]
])('%s', async (_what, output, steps, expected) => {
  expect(await play(output, steps)).toEqual(expected)
})

it('joins no halves of two queries across output that was lost while hidden', async () => {
  const steps = 'print 1, codex, hide, print 2, lose 3, show, answer 3, wait, print 4'

  expect(await play('o|ne\x1b[6|n two\x1b[|6nend', steps)).toEqual(['one twoend', 'answer'])
})

it('restores output that a pane with pictures dropped when its restore ended while hidden', async () => {
  vi.spyOn(inlineImages, 'terminalHasStoredInlineImages').mockReturnValue(true)
  const steps = 'print 1, hide, gap, show, wait, answer 2, image 2, print 3, hide, pause, pause'

  expect(await play('o|ne|two', `${steps}, show, wait, answer 3`)).toEqual(['onetwo'])
})

it('leaves an unfinished clipboard write whose end was lost', () => {
  const output = new PaneUnwrittenOutput()
  const data = '\x1b]52;c;aGk='
  output.noteArrival('pty', 1, data, { seq: 11 })
  output.continueWith(data, { data, seq: 11 })
  output.noteArrival('pty', 1, 'text', { seq: 24 })
  output.settle(24)

  expect(output.continueWith('\x1b[c', { data: '\x1b[c' })).toBe(LEAVE_SEQUENCE)
})

it('takes signals out of output that the pane dropped before newer ones', () => {
  const output = new PaneUnwrittenOutput()
  output.noteArrival('remote:host@@pty', 1, OLD_FOLDER, { seq: OLD_FOLDER.length })
  const { arrivedSeq } = output
  const covered = output.takeCovered(99, {}, [{ data: LEAVE_SEQUENCE + FOLDER, arrivedSeq }])

  expect(covered.text).toBe(LEAVE_SEQUENCE + OLD_FOLDER + FOLDER)
})
