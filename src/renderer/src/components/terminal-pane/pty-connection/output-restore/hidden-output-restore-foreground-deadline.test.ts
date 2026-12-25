import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { restorePtyModelsAfterPortReplacement } from '../../pty-transport/delivery/pty-model-restore-channel'
import { TerminalStreamPosition } from '../../pty-transport/delivery/terminal-stream-position'
import { bindModelRestoreNeededSubscription } from '../output/model-restore-needed-subscription'
import { bindForegroundOutputRefresh } from '../output/foreground-output-refresh'
import { bindHiddenOutputFloodRepaint } from './hidden-output-flood-repaint'
import { bindAbandonHiddenOutputRestore } from './hidden-output-restore-abandon'
import { bindHiddenOutputRestoreChunk } from './hidden-output-restore-chunk'
import { bindHiddenOutputRestoreDrain } from './hidden-output-restore-drain'
import { bindHiddenOutputRestoreRequest } from './hidden-output-restore-request'
import {
  bindHiddenOutputRestoreDemand,
  bindHiddenOutputRestoreReset
} from './hidden-output-restore-state'
import { bindSerializeHiddenOutputSnapshot } from './hidden-output-snapshot-serialize'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const LOCAL_PTY = 'local-pty'

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore installers under test read only the restore, transport and output fields provided here.
  return value as T
}

/** A revealed pane whose hidden-output restore is waiting on main's buffer snapshot. */
function createRevealedPane(getMainBufferSnapshot: () => Promise<unknown>, ptyId = LOCAL_PTY) {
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
    hiddenOutputRestoreNeeded: true,
    hiddenOutputRestoreInFlight: null,
    hiddenOutputRestorePtyId: ptyId,
    hiddenOutputRestorePendingChunks: [],
    hiddenOutputRestorePendingChars: 0,
    hiddenOutputRestorePendingOverflow: false,
    hiddenOutputRestoreFreshSnapshotNeeded: false,
    hiddenOutputRestoreRetryDeferred: false,
    hiddenOutputRestoreScheduled: false,
    hiddenOutputRestoreDeferredRetryTimer: null,
    hiddenOutputRestoreForegroundDeadlineTimer: null,
    hiddenOutputRestoreDeferredRetryAttempts: 0,
    hiddenOutputRestoreRemoteOutcomeAttempts: 0,
    hiddenOutputRestoreLocalGateAttempts: 0,
    hiddenOutputRestoreAbandonCycles: 0,
    hiddenOutputRestoreLegacyPtyId: null,
    hiddenOutputRestoreLatestDropEpisode: null,
    hiddenOutputRestoreUnhideSeq: null,
    hiddenOutputRestoreReplayingSnapshot: null,
    hiddenOutputRestoreGeneration: 0,
    hiddenOutputRestoreFloodRepaintTimer: null,
    hiddenOutputRestoreFloodSuppressedUntil: 0,
    cancelHiddenOutputRestoreFloodRepaintPark: null,
    hiddenOutputSnapshotScrollRestore: null,
    pendingHiddenSnapshotFit: null,
    hiddenStartupRendererQueryPending: '',
    hiddenRendererStateDirty: false,
    restoredSnapshotExpectedStartSeq: null,
    canUseMainBufferSnapshot: (id: string | null) => id === ptyId,
    canUseHiddenOutputSnapshot: (id: string | null) => id === ptyId,
    resetHiddenOutputRestoreIfPtyChanged: vi.fn(),
    salvageRendererQueriesFromDiscardedRestoreData: vi.fn(),
    answerSnapshotCoveredQueries: vi.fn(),
    setRestoredSnapshotBaseline: vi.fn(),
    ackHiddenOutputRestoreApplied: vi.fn(),
    recordRendererOrderedSeq: vi.fn(),
    admitStreamBytes: (data: string) => data,
    applyMainBufferSnapshot: async (snapshot: { data: string }) => {
      writes.push(`snapshot:${snapshot.data}`)
    },
    writeAbandonedRestoreGap: () => writes.push('gap-reset'),
    writeRestoreUnavailableWarning: () => writes.push('unavailable-warning'),
    writePtyOutputToXterm: (data: string) => writes.push(data)
  })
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

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('restores queued output lost on port replacement before draining later live bytes', async () => {
  const { session, writes } = createRevealedPane(async () => ({
    data: 'XY',
    cols: 80,
    rows: 24,
    seq: 2
  }))
  session.hiddenOutputRestoreNeeded = false
  session.hiddenOutputRestorePtyId = null
  const subscribe = bindModelRestoreNeededSubscription(session)
  subscribe(LOCAL_PTY)
  try {
    session.writePtyOutputToXterm('X', true)
    // Y was queued on the retired port. Only the snapshot contains it.
    restorePtyModelsAfterPortReplacement()
    if (session.hiddenOutputRestoreInFlight) {
      session.queueLiveChunkDuringRestore('Z', { seq: 3 })
      await session.hiddenOutputRestoreInFlight
    } else {
      session.writePtyOutputToXterm('Z', true)
    }
    expect(writes.slice(-2)).toEqual(['snapshot:XY', 'Z'])
  } finally {
    subscribe(null)
  }
})
