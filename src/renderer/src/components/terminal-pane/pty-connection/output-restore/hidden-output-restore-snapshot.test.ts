import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import { TerminalKittyKeyboardModeTracker } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { bindSnapshotKittyKeyboardModes } from '../emulation/snapshot-kitty-keyboard-modes'
import { bindFreshSpawnFollowReset } from '../output/fresh-spawn-follow-reset'
import { bindHiddenOutputRestoreSnapshot } from './hidden-output-restore-snapshot'

function writeHeadlessTerminal(term: Terminal, data: string | Uint8Array): Promise<void> {
  return new Promise((resolve) => term.write(data, resolve))
}

it('restores buffer and modes without erasing painted text for an escape-only alternate-screen snapshot', async () => {
  const createFixture = () => {
    const term = new Terminal({ allowProposedApi: true, vtExtensions: { kittyKeyboard: true } })
    const kittyKeyboardModes = new TerminalKittyKeyboardModeTracker()
    kittyKeyboardModes.reset()
    const redrawReasons: string[] = []
    const replay: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the replay step of the restore reads only these fields; the coordinator skips the post-restore fit.
    const session = {
      disposed: false,
      pane: { id: 1, terminal: term },
      deps: { isVisibleRef: { current: false } },
      transport: { getPtyId: () => 'pty-1' },
      hiddenRestore: { generation: 0, paintedPast: () => undefined },
      hiddenOutputSnapshotScrollRestore: null,
      hiddenRendererStateDirty: true,
      kittyKeyboardModes,
      structuralReplayCoordinator: { run: async (restore: () => Promise<void>) => restore() },
      rendererSequence: { record: () => {} },
      hasLiveAgentReattachStatusOrTitleSignal: () => false,
      isPaneOnAlternateScreen: () => term.buffer.active.type === 'alternate',
      requestRemoteProgramRedraw: (reason: string) => redrawReasons.push(reason)
    } as unknown as ConnectPanePtySession
    bindFreshSpawnFollowReset(session)
    bindSnapshotKittyKeyboardModes(session)
    bindHiddenOutputRestoreSnapshot(session)
    session.writeReplayData = (data: string) => {
      replay.push(data)
    }
    return { term, session, replay, redrawReasons }
  }

  const escapeOnly = '\x1b[0m\x1b[?1049h\x1b[2J\x1b[?1004h\x1b[?25l'

  const fromNormal = createFixture()
  try {
    await fromNormal.session.applyMainBufferSnapshot({
      data: escapeOnly,
      alternateScreen: true,
      cols: 80,
      rows: 24
    })
    expect(fromNormal.replay.join('')).not.toContain('\x1b[2J')
    await writeHeadlessTerminal(fromNormal.term, fromNormal.replay.join(''))
    expect(fromNormal.term.buffer.active.type).toBe('alternate')
    expect(fromNormal.term.modes.sendFocusMode).toBe(true)
    expect(fromNormal.redrawReasons).toEqual(['restore-imageless'])
  } finally {
    fromNormal.term.dispose()
  }

  const fromAlt = createFixture()
  try {
    await writeHeadlessTerminal(fromAlt.term, '\x1b[?1049h\x1b[>25uTUI FRAME\x1b[4h\x1b[2;5r')
    await fromAlt.session.applyMainBufferSnapshot({
      data: '',
      frameRestoreAnsi: escapeOnly,
      alternateScreen: true,
      cols: 80,
      rows: 24
    })
    expect(fromAlt.replay.join('')).not.toContain('\x1b[2J')
    expect(fromAlt.replay.join('')).not.toContain('\x1b[?1049h')
    await writeHeadlessTerminal(fromAlt.term, fromAlt.replay.join(''))
    expect(fromAlt.term.buffer.active.type).toBe('alternate')
    expect(fromAlt.term.modes.sendFocusMode).toBe(true)
    expect(fromAlt.term.modes.insertMode).toBe(false)
    expect(fromAlt.term.buffer.active.getLine(0)?.translateToString(true)).toBe('TUI FRAME')
    await writeHeadlessTerminal(fromAlt.term, '\x1b[5;1H\n')
    expect(fromAlt.term.buffer.active.cursorY).toBe(5)
    expect(fromAlt.redrawReasons).toEqual(['restore-imageless'])
    const replies: string[] = []
    fromAlt.term.onData((reply) => replies.push(reply))
    await writeHeadlessTerminal(fromAlt.term, '\x1b[<u\x1b[?1049l\x1b[?u')
    expect(replies).toEqual(['\x1b[?0u'])
  } finally {
    fromAlt.term.dispose()
  }
})
