/* oxlint-disable curly, no-control-regex, no-unused-expressions, no-unused-vars, prefer-template -- throwaway measuring code, kept equal to the locally checked version */
import { appendFileSync } from 'node:fs'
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
      const wasAsking = session.hiddenRestore.inFlight !== null
      session.markHiddenOutputRestoreNeeded()
      if (wasAsking) session.hiddenRestore.requireFreshSnapshot()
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
  for (let i = 0; i < 100; i++) {
    const { data, escape } = imageAt(text.length)
    requests.shift()?.({
      data,
      cols: 80,
      rows: 24,
      seq: text.length,
      pendingEscapeTailAnsi: escape
    })
    await vi.advanceTimersByTimeAsync(3_000)
  }
  const screen = terminal.buffer.active.getLine(0)?.translateToString(true)
  terminal.dispose()
  return [screen, ...signals]
}

let seed = 1
const rnd = (n: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return Math.floor((seed / 0x7fffffff) * n) % n
}
/** Random orders of blocks, losses and images around the cuts of one open string. */
function steps(): string {
  const out = ['print 1']
  let at = 1,
    image = 0,
    owed = 0,
    hidden = false,
    asked = false
  const cuts = process.env.WQ ? 6 : 5
  // A host sends no output again that an image it pushed shows.
  const push = (end: number) => {
    image = Math.max(image, Math.min(cuts, end))
    out.push(`image ${image}`)
    if (image > at) {
      at = image
      out.push(`${process.env.WQ === 'sig' && !owed ? 'signals' : 'lose'} ${at}`)
    }
    owed = 0
  }
  while (at < cuts) {
    const what = rnd(9)
    if (what < 3) {
      at += 1
      out.push(`print ${at}`)
    } else if (what === 3) {
      at += 1
      owed = at
      out.push(`lose ${at}`)
      if (rnd(2)) (out.push('gap'), (asked = true))
      else push(at + rnd(3))
    } else if (what === 4) push(at + rnd(3))
    else if (what === 5) {
      out.push('ask')
      asked = true
    } else if (what === 6) {
      image = Math.max(image, Math.min(cuts, at + rnd(2)))
      out.push(`answer ${image}`)
      if (asked && !hidden && image >= owed) owed = 0
      asked = false
    } else if (what === 7) {
      hidden = !hidden
      out.push(hidden ? 'hide' : 'show')
    } else out.push(['wait', 'pause', 'stall'][rnd(3)]!)
  }
  if (hidden) out.push('show')
  image = Math.max(image, at)
  if (owed || rnd(2)) out.push(`image ${image}`)
  out.push(
    `answer ${image}`,
    'wait',
    `answer ${image}`,
    'pause',
    `answer ${image}`,
    `print ${cuts + 1}`,
    'wait',
    `answer ${cuts + 1}`
  )
  return out.join(', ')
}
it('short', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const from = Number(process.env.FROM),
    runs = Number(process.env.RUNS)
  let bad = 0
  for (let n = from; n < from + runs; n++) {
    seed = n * 7919
    for (let i = 0; i < 5; i++) rnd(9)
    const kind = ['52;c;', process.env.WQ === 'sig' ? '52;c;' : '0;', '7;file://h/'][n % 3]!,
      long = n % 2 ? 'aGk='.repeat(1100) : 'aGk='
    let output = `o|ne\x1b]${kind}${long}|aGk=|aGk=|aGk=|aGk=\x07two`,
      want = 'onetwo'
    if (process.env.WQ) {
      const text =
        'o' +
        Array.from(
          { length: 3 + rnd(4) },
          (_, i) =>
            [
              `w${i}`,
              `\x1b]${kind}${process.env.WQ === 'sig' ? Buffer.from(`k${i}k`).toString('base64') : rnd(3) ? 'aGk=' : long}\x07`,
              `\x1b[3${i}m`,
              `\x1b]${kind}${process.env.WQ === 'sig' ? Buffer.from(`k${i}k`).toString('base64') : 'aGk='}\x1b\\`
            ][rnd(4)]
        ).join('') +
        'two'
      const at = new Set([1])
      for (let k = 0; at.size < 6 && k < 200; k++) {
        const p = 1 + rnd(text.length - 1)
        at.add(rnd(3) ? Math.min(p, 1 + rnd(30)) : p)
        if (text.length < 9) break
      }
      const cutsAt = [...at].sort((x, y) => x - y)
      if (cutsAt.length < 6) continue
      output =
        cutsAt.map((p, i) => text.slice(i ? cutsAt[i - 1] : 0, p)).join('|') +
        '|' +
        text.slice(cutsAt[5])
      // oxlint-disable-next-line no-control-regex
      want = text.replace(/\x1b(?:\[[\d;]*m|\][^\x07\x1b]*(?:\x07|\x1b\\))/g, '')
    }
    const plan = process.env.PLAN?.split(';')[n - from] ?? steps()
    const got = await play(output, plan)
    if (process.env.WQ === 'sig') {
      const sent = [...output.replaceAll('|', '').matchAll(/\x1b\](\d+);([^\x07\x1b]*)/g)].map(
        (m) => m[2]!
      )
      const at = got
        .slice(1)
        .filter((x) => sent.includes(x))
        .map((x) => sent.indexOf(x))
      const why = [
        at.some((x, k) => at.slice(0, k).some((y) => y > x)) && 'ORDER',
        new Set(at).size !== at.length && 'TWICE',
        !/lose/.test(plan) && new Set(at).size < new Set(sent).size && 'LOST'
      ].filter(Boolean)
      if (why.length) {
        bad++
        appendFileSync(
          process.env.OUTLOG!,
          `seed ${n} ${why.join(' ')} [${plan}] ${JSON.stringify(got.slice(1))} OF ${JSON.stringify(output)}\n`
        )
      }
      continue
    }
    if (got[0] !== want || process.env.PLAN) {
      bad++
      appendFileSync(
        process.env.OUTLOG!,
        `seed ${n} TEXT [${plan}] ${String(got[0]).slice(0, 60)} WANT ${want} ${process.env.WQ ? JSON.stringify(output).replaceAll('aGk='.repeat(1100), 'LONG') : ''}\n`
      )
    }
  }
  appendFileSync(process.env.OUTLOG!, `TOTAL ${runs} bad ${bad}\n`)
}, 3600000)
