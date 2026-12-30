import { vi } from 'vitest'
import { TerminalStreamPosition } from '../../pty-transport/delivery/terminal-stream-position'
import { bindForegroundOutputRefresh } from '../output/foreground-output-refresh'
import { bindLiveDataCallback } from '../output/live-data-callback'
import { bindWritePtyOutputToXterm } from '../output/write-pty-output-to-xterm'
import { ReattachLiveDataDeferral } from '../output/reattach-live-data-deferral'
import { bindDeferredColdRestoreAndSnapshot } from '../deferred-cold-restore-and-snapshot'
import { bindHiddenOutputFloodRepaint } from './hidden-output-flood-repaint'
import { bindAbandonHiddenOutputRestore } from './hidden-output-restore-abandon'
import { bindHiddenOutputRestoreChunk } from './hidden-output-restore-chunk'
import { bindHiddenOutputRestoreDrain } from './hidden-output-restore-drain'
import { bindHiddenOutputRestoreRequest } from './hidden-output-restore-request'
import {
  bindHiddenOutputRestoreDemand,
  bindHiddenOutputRestoreReset,
  initializeHiddenOutputRestoreState
} from './hidden-output-restore-state'
import { bindHiddenOutputRestoreSnapshot } from './hidden-output-restore-snapshot'
import { bindSerializeHiddenOutputSnapshot } from './hidden-output-snapshot-serialize'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export const LOCAL_PTY = 'local-pty'

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore installers under test read only the restore, transport and output fields provided here.
  return value as T
}

/** A revealed pane whose hidden-output restore is waiting on main's buffer snapshot. */
export function createRevealedPane(
  getMainBufferSnapshot: () => Promise<unknown>,
  ptyId = LOCAL_PTY
) {
  const writes: string[] = []
  const transport = { getPtyId: () => ptyId }
  vi.stubGlobal('window', { api: { pty: { getMainBufferSnapshot } } })
  const session = testDouble<ConnectPanePtySession>({
    pane: { id: 1, terminal: { options: { scrollback: 1000 } } },
    disposed: false,
    manager: {},
    deps: {
      isVisibleRef: { current: true },
      isActiveRef: { current: true },
      tabId: 'tab-1',
      paneTransportsRef: { current: new Map([[1, transport]]) }
    },
    transport,
    streamPosition: new TerminalStreamPosition(),
    transportStreamGeneration: 1,
    pendingHiddenSnapshotFit: null,
    hiddenStartupRendererQueryPending: '',
    hiddenRendererStateDirty: false,
    canUseMainBufferSnapshot: (id: string | null) => id === ptyId,
    canUseHiddenOutputSnapshot: (id: string | null) => id === ptyId,
    resetHiddenOutputRestoreIfPtyChanged: vi.fn(),
    salvageRendererQueriesFromDiscardedRestoreData: vi.fn(),
    answerSnapshotCoveredQueries: vi.fn(),
    ackHiddenOutputRestoreApplied: vi.fn(),
    rendererSequence: { record: vi.fn() },
    admitStreamBytes: (data: string) => data,
    applyMainBufferSnapshot: async (snapshot: { data: string }) => {
      writes.push(`snapshot:${snapshot.data}`)
    },
    writeAbandonedRestoreGap: () => writes.push('gap-reset'),
    writeRestoreUnavailableWarning: () => writes.push('unavailable-warning'),
    writePtyOutputToXterm: (data: string) => writes.push(data)
  })
  initializeHiddenOutputRestoreState(session)
  bindForegroundOutputRefresh(session)
  bindHiddenOutputFloodRepaint(session)
  bindHiddenOutputRestoreDemand(session)
  bindHiddenOutputRestoreChunk(session)
  bindHiddenOutputRestoreDrain(session)
  bindAbandonHiddenOutputRestore(session)
  bindSerializeHiddenOutputSnapshot(session)
  bindHiddenOutputRestoreRequest(session)
  bindHiddenOutputRestoreReset(session)
  return { session, writes }
}

/** The same pane on a remote host, which can also push images of its own. */
export function createRemotePane(getMainBufferSnapshot: () => Promise<unknown>) {
  const { session, writes } = createRevealedPane(getMainBufferSnapshot, 'remote:host@@terminal')
  const record = (data: string): void => {
    // oxlint-disable-next-line no-control-regex -- only the text matters here, not the resets around it.
    const text = data.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*\x07|[ -/]*[0-~])|\x18/g, '')
    if (text) {
      writes.push(text)
    }
  }
  Object.assign(session.pane.terminal, {
    cols: 80,
    rows: 24,
    write: (_data: string, parsed?: () => void) => parsed?.()
  })
  session.reattachDeferral = new ReattachLiveDataDeferral(session)
  bindDeferredColdRestoreAndSnapshot(session)
  bindHiddenOutputRestoreSnapshot(session)
  bindLiveDataCallback(session)
  bindWritePtyOutputToXterm(session)
  Object.assign(session, {
    deps: { ...session.deps, isVisibleRef: { current: true } },
    paneStartup: null,
    structuralReplayCoordinator: { run: async (replay: () => Promise<void>) => await replay() },
    replayWriteQueue: Promise.resolve(),
    isPaneOnAlternateScreen: () => false,
    rememberReattachPayloadAgentSignal: vi.fn(),
    applySnapshotKittyKeyboardModes: vi.fn(),
    chooseReattachReplayReset: () => '',
    hasLiveAgentReattachStatusOrTitleSignal: () => false,
    kittyKeyboardModes: { isAlternateScreen: false, snapshotFlags: 0 },
    skippedQueryCarry: null,
    writeReplayEpilogue: async () => {},
    writeReplayData: record,
    writeReplayDataAsync: async (data: string) => record(data),
    writePtyOutputToXterm: record,
    respondToDiscardedPixelSizeQueries: vi.fn(),
    agentCompletionCoordinator: { observeOutputActivity: vi.fn() },
    observeStartupDraftPasteReadiness: vi.fn(),
    observeLiveMode2031Chunk: vi.fn(),
    mainSideEffectAuthority: true,
    takeHiddenStartupRendererQueryPendingForForeground: () => null,
    metaAfterConsumingCurrentChars: (meta: unknown) => meta,
    rendererSequence: { record: vi.fn(), observeRegression: vi.fn() },
    shouldSkipHiddenRendererOutput: () => false,
    schedulePendingStartupCommandDelivery: vi.fn(),
    sendFocusedReattachFocusInAfterReplay: vi.fn()
  })
  return { session, writes }
}

/** Main's buffer-snapshot IPC, where each request is answered only when the test says so. */
export function createSnapshotRequests() {
  const answers: ((snapshot: unknown) => void)[] = []
  const getMainBufferSnapshot = vi.fn(
    () =>
      new Promise<unknown>((resolve) => {
        answers.push(resolve)
      })
  )
  const answer = (request: number, frame: object = {}): void => {
    answers[request]?.({ data: 'frame', seq: 100, ...frame, cols: 80, rows: 24 })
  }
  return { getMainBufferSnapshot, answer }
}
