import { Terminal } from '@xterm/headless'
import { expect, it, vi } from 'vitest'
import { TerminalKittyKeyboardModeTracker } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { bindSnapshotKittyKeyboardModes } from '../emulation/snapshot-kitty-keyboard-modes'
import { bindFreshSpawnFollowReset } from '../output/fresh-spawn-follow-reset'
import { writeHeadlessTerminal } from '../test-fixtures/pty-connection-test-async'
import { bindHiddenOutputRestoreSnapshot } from './hidden-output-restore-snapshot'
import { bindHiddenPaneMode2031Facts } from '../emulation/pane-mode-2031-state'
import { INITIAL_MODE_2031_REPLY_SCAN_STATE } from '../../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'

vi.mock('@/lib/terminal/appearance/terminal-theme', () => ({
  getSystemPrefersDark: () => true
}))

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
      isPaneOnAlternateScreen: () => term.buffer.active.type === 'alternate',
      syncMode2031StatusToPane: () => {}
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
  { name: 'nothing since the request', after: null, image: true, restored: true },
  { name: 'a retirement', after: 'handleMode2031RetiredFact', image: true, restored: false },
  {
    name: 'a withdrawal fact',
    after: 'handleMode2031UnsubscribeFact',
    image: true,
    restored: false
  },
  { name: 'a subscribe fact', after: 'handleMode2031SubscribeFact', image: false, restored: false }
] as const)(
  'restores a gated pane’s 2031 state from the image only while it is the newest: $name',
  async ({ after, image, restored }) => {
    const term = new Terminal({ allowProposedApi: true })
    const kittyKeyboardModes = new TerminalKittyKeyboardModeTracker()
    kittyKeyboardModes.reset()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the replay step of the restore reads only these fields; the coordinator skips the post-restore fit.
    const session = {
      disposed: false,
      pane: { id: 1, terminal: term },
      deps: {
        isVisibleRef: { current: false },
        paneMode2031Ref: { current: new Map<number, boolean>() },
        paneLastThemeModeRef: { current: new Map() }
      },
      transport: { getPtyId: () => 'pty-1' },
      // Gated: this pane learns 2031 decisions only from main's facts.
      isHiddenDeliveryGateManagedPty: () => true,
      remoteOutputGatedPtyId: null,
      mode2031ReplyScanState: INITIAL_MODE_2031_REPLY_SCAN_STATE,
      hiddenOutputRestoreGeneration: 0,
      hiddenOutputSnapshotScrollRestore: null,
      hiddenRendererStateDirty: true,
      kittyKeyboardModes,
      structuralReplayCoordinator: { run: async (restore: () => Promise<void>) => restore() },
      recordRendererOrderedSeq: () => {},
      hasLiveAgentReattachStatusOrTitleSignal: () => false,
      isPaneOnAlternateScreen: () => false
    } as unknown as ConnectPanePtySession
    bindFreshSpawnFollowReset(session)
    bindSnapshotKittyKeyboardModes(session)
    bindHiddenOutputRestoreSnapshot(session)
    bindHiddenPaneMode2031Facts(session)
    const restoreMode2031Subscription = vi.fn()
    const syncMode2031StatusToPane = vi.fn()
    session.restoreMode2031Subscription = restoreMode2031Subscription
    session.syncMode2031StatusToPane = syncMode2031StatusToPane
    session.writeReplayData = () => {}
    try {
      const decisionsAtRequest: number = session.mode2031LiveDecisions
      if (after) {
        session[after]()
      }
      await session.applyMainBufferSnapshot(
        { data: 'tui frame', cols: 80, rows: 24, mode2031Subscribed: image },
        decisionsAtRequest
      )
      expect(restoreMode2031Subscription).toHaveBeenCalledTimes(restored ? 1 : 0)
      // The image repaints over bytes this xterm never parses; its DECRQM answer follows the newer decision.
      expect(syncMode2031StatusToPane).toHaveBeenCalledTimes(restored ? 0 : 1)
    } finally {
      term.dispose()
    }
  }
)
