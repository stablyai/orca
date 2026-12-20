import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import { TerminalKittyKeyboardModeTracker } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { bindSnapshotKittyKeyboardModes } from '../emulation/snapshot-kitty-keyboard-modes'
import { bindFreshSpawnFollowReset } from '../output/fresh-spawn-follow-reset'
import { bindHiddenOutputRestoreSnapshot } from './hidden-output-restore-snapshot'

it('skips clearing and requests redraw for an escape-only alternate-screen snapshot', async () => {
  const term = new Terminal({ allowProposedApi: true })
  const kittyKeyboardModes = new TerminalKittyKeyboardModeTracker()
  kittyKeyboardModes.reset()
  const redrawReasons: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the replay step of the restore reads only these fields; the coordinator skips the post-restore fit.
  const session = {
    disposed: false,
    pane: { id: 1, terminal: term },
    deps: { isVisibleRef: { current: false } },
    transport: { getPtyId: () => 'pty-1' },
    hiddenOutputRestoreGeneration: 0,
    hiddenOutputSnapshotScrollRestore: null,
    hiddenRendererStateDirty: true,
    kittyKeyboardModes,
    structuralReplayCoordinator: { run: async (restore: () => Promise<void>) => restore() },
    recordRendererOrderedSeq: () => {},
    hasLiveAgentReattachStatusOrTitleSignal: () => false,
    isPaneOnAlternateScreen: () => term.buffer.active.type === 'alternate',
    requestRemoteProgramRedraw: (reason: string) => redrawReasons.push(reason)
  } as unknown as ConnectPanePtySession
  bindFreshSpawnFollowReset(session)
  bindSnapshotKittyKeyboardModes(session)
  bindHiddenOutputRestoreSnapshot(session)
  const replay: string[] = []
  session.writeReplayData = (data: string) => {
    replay.push(data)
  }
  try {
    await session.applyMainBufferSnapshot({
      data: '\x1b[0m\x1b[?1049h\x1b[?25l',
      alternateScreen: true,
      cols: 80,
      rows: 24
    })
    expect(replay.join('')).not.toContain('\x1b[2J')
    expect(redrawReasons).toEqual(['restore-imageless'])
  } finally {
    term.dispose()
  }
})
