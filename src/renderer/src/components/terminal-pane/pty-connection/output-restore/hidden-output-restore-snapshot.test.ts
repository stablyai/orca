import { Terminal } from '@xterm/headless'
import { expect, it, vi } from 'vitest'
import { TerminalKittyKeyboardModeTracker } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { bindSnapshotKittyKeyboardModes } from '../emulation/snapshot-kitty-keyboard-modes'
import { bindFreshSpawnFollowReset } from '../output/fresh-spawn-follow-reset'
import { writeHeadlessTerminal } from '../test-fixtures/pty-connection-test-async'
import { bindHiddenOutputRestoreSnapshot } from './hidden-output-restore-snapshot'

const TUI_ENTER = '\x1b[?1049h\x1b[?1004h'

it.each([
  {
    name: 'a TUI that exited while hidden',
    beforeHide: TUI_ENTER,
    hiddenGap: '\x1b[?1049l',
    snapshotData: 'shell$ ',
    focusReporting: false
  },
  {
    name: 'a TUI that started while hidden',
    beforeHide: '',
    hiddenGap: TUI_ENTER,
    snapshotData: `${TUI_ENTER}tui frame`,
    focusReporting: true
  }
])(
  'picks the hidden-restore reset from the gap, not the pre-replay buffer: $name',
  async ({ beforeHide, hiddenGap, snapshotData, focusReporting }) => {
    const term = new Terminal({ allowProposedApi: true })
    const kittyKeyboardModes = new TerminalKittyKeyboardModeTracker()
    kittyKeyboardModes.reset()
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
      isPaneOnAlternateScreen: () => term.buffer.active.type === 'alternate'
    } as unknown as ConnectPanePtySession
    bindFreshSpawnFollowReset(session)
    bindSnapshotKittyKeyboardModes(session)
    bindHiddenOutputRestoreSnapshot(session)
    const replay: string[] = []
    session.writeReplayData = (data: string) => {
      replay.push(data)
    }
    try {
      kittyKeyboardModes.scan(beforeHide)
      await writeHeadlessTerminal(term, beforeHide)
      // Hidden bytes reach the mirror but never xterm; the snapshot replaces them.
      kittyKeyboardModes.scan(hiddenGap)
      // Remote snapshots omit alternateScreen for owners not proven to be the shell.
      await session.applyMainBufferSnapshot({ data: snapshotData, cols: 80, rows: 24 })
      await writeHeadlessTerminal(term, replay.join(''))
      expect(term.modes.sendFocusMode).toBe(focusReporting)
    } finally {
      term.dispose()
    }
  }
)

it.each([
  { name: 'nothing decided since the request', decisionsSinceRequest: 0, restored: true },
  { name: 'a retirement since the request', decisionsSinceRequest: 1, restored: false }
])(
  'restores the image’s 2031 state only while it is the newest: $name',
  async ({ decisionsSinceRequest, restored }) => {
    const term = new Terminal({ allowProposedApi: true })
    const kittyKeyboardModes = new TerminalKittyKeyboardModeTracker()
    kittyKeyboardModes.reset()
    const restoreMode2031Subscription = vi.fn()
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
      isPaneOnAlternateScreen: () => false,
      mode2031LiveDecisions: 3,
      restoreMode2031Subscription
    } as unknown as ConnectPanePtySession
    bindFreshSpawnFollowReset(session)
    bindSnapshotKittyKeyboardModes(session)
    bindHiddenOutputRestoreSnapshot(session)
    session.writeReplayData = () => {}
    try {
      // The snapshot was requested before main retired the subscription its image still holds.
      await session.applyMainBufferSnapshot(
        { data: 'tui frame', cols: 80, rows: 24, mode2031Subscribed: true },
        3 - decisionsSinceRequest
      )
      expect(restoreMode2031Subscription).toHaveBeenCalledTimes(restored ? 1 : 0)
    } finally {
      term.dispose()
    }
  }
)
