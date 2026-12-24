import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { restorePtyModelsAfterPortReplacement } from '../../pty-transport/delivery/pty-model-restore-channel'
import { TerminalStreamPosition } from '../../pty-transport/delivery/terminal-stream-position'
import { bindModelRestoreNeededSubscription } from '../output/model-restore-needed-subscription'
import { bindForegroundOutputRefresh } from '../output/foreground-output-refresh'
import { bindHiddenOutputFloodRepaint } from './hidden-output-flood-repaint'
import { bindAbandonHiddenOutputRestore } from './hidden-output-restore-abandon'
import { bindHiddenOutputRestoreChunk } from './hidden-output-restore-chunk'
import { bindHiddenOutputRestoreDrain } from './hidden-output-restore-drain'
import {
  HIDDEN_OUTPUT_RESTORE_DEFERRED_RETRY_MAX,
  HIDDEN_OUTPUT_RESTORE_DEFERRED_RETRY_MS,
  HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS,
  HIDDEN_OUTPUT_RESTORE_FOREGROUND_TIMEOUT_MS,
  HIDDEN_OUTPUT_RESTORE_REARM_MAX
} from './hidden-output-restore-limits'
import { bindHiddenOutputRestoreRequest } from './hidden-output-restore-request'
import {
  bindHiddenOutputRestoreDemand,
  bindHiddenOutputRestoreReset
} from './hidden-output-restore-state'
import { bindSerializeHiddenOutputSnapshot } from './hidden-output-snapshot-serialize'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const LOCAL_PTY = 'local-pty'
const SSH_PTY = 'ssh:target-1@@pty-1'
const SNAPSHOT_SEQ = 100
const SLOW_SNAPSHOT_MS = 1200
const REPAINT_SNAPSHOT_MS = 50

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
    hiddenInlineImageRedrawPtyId: null,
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

function revealWithLiveRedraw(session: ConnectPanePtySession): void {
  // A TUI redraw lands after reveal, while main is still serializing the snapshot.
  session.queueLiveChunkDuringRestore('redraw-1', { seq: SNAPSHOT_SEQ + 8 })
  session.requestHiddenOutputRestoreIfNeeded()
  session.queueLiveChunkDuringRestore('redraw-2', { seq: SNAPSHOT_SEQ + 16 })
}

/** Main's buffer-snapshot IPC, where each request is answered only when the test says so. */
function createSnapshotRequests() {
  const answers: ((snapshot: unknown) => void)[] = []
  const getMainBufferSnapshot = vi.fn(
    () =>
      new Promise<unknown>((resolve) => {
        answers.push(resolve)
      })
  )
  const answer = (request: number): void => {
    answers[request]?.({ data: 'frame', cols: 80, rows: 24, seq: SNAPSHOT_SEQ })
  }
  return { getMainBufferSnapshot, answer }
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

it('asks the program for lost inline images once, after the last snapshot', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRevealedPane(getMainBufferSnapshot)
  session.requestRemoteProgramRedraw = () => writes.push('ask-redraw')
  session.hiddenInlineImageRedrawPtyId = LOCAL_PTY
  session.requestHiddenOutputRestoreIfNeeded()
  session.deps.isVisibleRef.current = false
  answer(0)
  await vi.advanceTimersByTimeAsync(0)
  expect(writes).toEqual(['snapshot:frame'])

  session.deps.isVisibleRef.current = true
  session.requestHiddenOutputRestoreIfNeeded()
  session.noteHiddenOutputRestoreFloodBackpressure()
  answer(1)
  await vi.advanceTimersByTimeAsync(0)
  expect(writes).toEqual(['snapshot:frame', 'snapshot:frame'])

  await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
  answer(2)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(writes).toEqual(['snapshot:frame', 'snapshot:frame', 'snapshot:frame', 'ask-redraw'])
})

describe('hidden-output restore foreground deadline', () => {
  it('repaints a local pane from main, not the loss banner, when its snapshot is slow', async () => {
    const { getMainBufferSnapshot, answer } = createSnapshotRequests()
    const { session, writes } = createRevealedPane(getMainBufferSnapshot)
    revealWithLiveRedraw(session)

    await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FOREGROUND_TIMEOUT_MS)
    expect(writes).toEqual(['gap-reset', 'redraw-1redraw-2'])
    // Main's first answer lands after the deadline, inside the flood-suppress window.
    const lateAnswerMs = SLOW_SNAPSHOT_MS - HIDDEN_OUTPUT_RESTORE_FOREGROUND_TIMEOUT_MS
    await vi.advanceTimersByTimeAsync(lateAnswerMs)
    answer(0)
    await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS - lateAnswerMs)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(REPAINT_SNAPSHOT_MS)
    answer(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual(['gap-reset', 'redraw-1redraw-2', 'snapshot:frame'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(writes).not.toContain('unavailable-warning')
  })

  it('keeps the SSH quiet rearm when its snapshot is late', async () => {
    const { getMainBufferSnapshot } = createSnapshotRequests()
    const { session, writes } = createRevealedPane(getMainBufferSnapshot, SSH_PTY)
    revealWithLiveRedraw(session)

    await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FOREGROUND_TIMEOUT_MS)
    expect(writes).toEqual(['gap-reset', 'redraw-1redraw-2'])
    expect(session.hiddenOutputRestoreFloodRepaintTimer).not.toBeNull()
  })

  it('discloses loss right away when local main answers null', async () => {
    const { session, writes } = createRevealedPane(async () => null)
    revealWithLiveRedraw(session)

    await vi.advanceTimersByTimeAsync(
      HIDDEN_OUTPUT_RESTORE_DEFERRED_RETRY_MS * HIDDEN_OUTPUT_RESTORE_DEFERRED_RETRY_MAX
    )
    expect(writes).toEqual(['unavailable-warning', 'redraw-1redraw-2'])
    expect(session.hiddenOutputRestoreFloodRepaintTimer).toBeNull()
  })

  it('ends in the loss banner after the quiet rearm budget of slow local cycles', async () => {
    const getMainBufferSnapshot = vi.fn(() => new Promise(() => {}))
    const { session, writes } = createRevealedPane(getMainBufferSnapshot)
    revealWithLiveRedraw(session)

    for (let cycle = 1; cycle <= HIDDEN_OUTPUT_RESTORE_REARM_MAX; cycle++) {
      await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FOREGROUND_TIMEOUT_MS)
      expect(session.hiddenOutputRestoreAbandonCycles).toBe(cycle)
      await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
      expect(getMainBufferSnapshot).toHaveBeenCalledTimes(cycle + 1)
      session.queueLiveChunkDuringRestore(`redraw-${cycle + 2}`, { seq: SNAPSHOT_SEQ + cycle * 32 })
    }
    expect(writes).not.toContain('unavailable-warning')

    await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FOREGROUND_TIMEOUT_MS)
    expect(writes.at(-2)).toBe('unavailable-warning')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(HIDDEN_OUTPUT_RESTORE_REARM_MAX + 1)
    expect(writes.filter((write) => write === 'unavailable-warning')).toHaveLength(1)
  })
})
