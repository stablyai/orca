import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isFinalAgentSessionReadRefusal } from '../../../../shared/agent-session/failures/structured-agent-session-read-refusal'
import type { AgentSessionRefusalReference } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  isSlowWorkspaceOpenBand,
  type ChatOpenFailureReason,
  type OpenPerformanceCountInput,
  type OpenTimingBand,
  type OpenWorkspaceCountBucket,
  type WorkspaceLongTaskBand
} from '../../../../shared/telemetry/schemas/telemetry-open-performance-schemas'
import type { StructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-contract'
import type { WorkspaceActivationOutcome } from '../../lib/workspace/activation/worktree-activation-outcome'
import { readLastWindowReactivation } from '@/lib/window-activity/use-window-active'
import { useAppStore } from '@/store/index'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

const OPEN_TIMEOUT_MS = 10_000
const OPEN_LATE_GRACE_MS = 5_000
const OPEN_STALE_MS = OPEN_TIMEOUT_MS + OPEN_LATE_GRACE_MS

type CountOpenSender = (count: OpenPerformanceCountInput) => void

// In-flight local transcript loads only, deleted on settle/dispose so split panes never double-count.
const activeChatOpens = new Set<string>()
let activeWorkspaceWatch: { dispose: () => void } | null = null

const countOpenSender = (): CountOpenSender | undefined =>
  globalThis.window?.api?.telemetryCountOpen

const isVisibleWindow = (): boolean => document.visibilityState === 'visible'

function timingBand(ms: number): OpenTimingBand | null {
  return ms < 100
    ? 'lt_100ms'
    : ms < 300
      ? 'lt_300ms'
      : ms < 500
        ? 'lt_500ms'
        : ms < 1_000
          ? 'lt_1s'
          : ms < 3_000
            ? 'lt_3s'
            : ms < OPEN_TIMEOUT_MS
              ? 'lt_10s'
              : null
}

function workspaceCountBucket(
  state: ReturnType<typeof useAppStore.getState>
): OpenWorkspaceCountBucket | undefined {
  const total =
    getIndexedAllWorktrees(selectWorktreesByRepo(state)).length +
    selectFolderWorkspaces(state).length
  return total <= 0 ? undefined : total <= 5 ? '1_5' : total <= 20 ? '6_20' : '21_plus'
}

function isWorkspaceStillActive(
  workspaceId: string,
  targetHostId: ExecutionHostId | null
): boolean {
  const current = useAppStore.getState()
  return (
    current.activeWorktreeId === workspaceId &&
    (current.activeWorkspaceExecutionHostId ?? null) === targetHostId &&
    current.activePendingCreationId === null &&
    current.activeView === 'terminal'
  )
}

function chatFailureReason(
  refusal: AgentSessionRefusalReference | undefined
): Exclude<ChatOpenFailureReason, 'timed_out'> {
  if (!refusal) {
    return 'read_error'
  }
  const reason = refusal.details?.reason
  return isFinalAgentSessionReadRefusal(refusal)
    ? 'unreadable'
    : refusal.code === 'agent_session_journal_unreadable' && reason === 'journalUnavailable'
      ? 'journal_unavailable'
      : refusal.code === 'agent_session_journal_unreadable' && reason === 'journalStorageFull'
        ? 'disk_full'
        : refusal.code === 'agent_session_identity_required' && reason === 'recordMissing'
          ? 'record_missing'
          : 'refused'
}

function createOpenPaintWatch(opts: {
  startedAt: number
  onResult: (band: OpenTimingBand | null) => void
  onDispose?: () => void
}) {
  let settled = false
  let paintScheduled = false
  let frameId: number | undefined
  let afterFrameId: number | undefined
  let timeoutId: number | undefined

  const dispose = (): void => {
    if (settled) {
      return
    }
    settled = true
    window.clearTimeout(timeoutId)
    if (frameId !== undefined) {
      window.cancelAnimationFrame(frameId)
    }
    window.clearTimeout(afterFrameId)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    opts.onDispose?.()
  }

  const finishIfVisible = (callback: (elapsed: number) => void): void => {
    if (settled) {
      return
    }
    const elapsed = performance.now() - opts.startedAt
    const visible = isVisibleWindow()
    dispose()
    // Drop only when the timer or settlement arrived far late (sleep/suspend); a visible page without a frame after 10 s counts as a stall.
    if (visible && elapsed <= OPEN_STALE_MS) {
      callback(elapsed)
    }
  }

  const onVisibilityChange = (): void => {
    if (!isVisibleWindow()) {
      dispose()
    }
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  timeoutId = window.setTimeout(() => {
    finishIfVisible(() => opts.onResult(null))
  }, OPEN_TIMEOUT_MS)

  const schedulePaint = (): void => {
    if (settled || paintScheduled) {
      return
    }
    paintScheduled = true
    frameId = window.requestAnimationFrame(() => {
      frameId = undefined
      if (!settled) {
        afterFrameId = window.setTimeout(
          () => finishIfVisible((elapsed) => opts.onResult(timingBand(elapsed))),
          0
        )
      }
    })
  }

  return { schedulePaint, finishIfVisible, dispose, isSettled: () => settled }
}

/** Captures start time before `owner.activate`; returns a watcher starter only for sampled cold local transcripts. */
export function beginChatOpen(
  sessionId: string,
  owner: Pick<StructuredAgentSessionReadOwner, 'getSnapshot' | 'subscribe'>,
  showsReplyText: boolean,
  isLocalTarget: boolean
): (() => () => void) | undefined {
  const send = countOpenSender()
  if (!send || !showsReplyText || !isLocalTarget || !isVisibleWindow()) {
    return undefined
  }
  const before = owner.getSnapshot().state
  if (activeChatOpens.has(sessionId) || before.epoch !== null) {
    return undefined
  }
  const startedAt = performance.now()
  return () => {
    let disposed = false
    let ownsActive = false
    let unsubscribeOwner: (() => void) | null = null
    const stopOwner = (): void => {
      unsubscribeOwner?.()
      unsubscribeOwner = null
    }
    const release = (): void => {
      stopOwner()
      if (ownsActive) {
        ownsActive = false
        activeChatOpens.delete(sessionId)
      }
    }
    const recordFailure = (reason: ChatOpenFailureReason): void => {
      send({ kind: 'chat_failed', reason })
      if (disposed || owner.getSnapshot().state.status === 'ready') {
        return
      }
      ownsActive = true
      activeChatOpens.add(sessionId)
      unsubscribeOwner = owner.subscribe(() => {
        if (disposed || owner.getSnapshot().state.status !== 'ready') {
          return
        }
        release()
        if (isVisibleWindow()) {
          send({ kind: 'chat_failed_recovered' })
        }
      })
    }
    const initial = owner.getSnapshot().state
    if (initial.status === 'error') {
      // Ignore a carried-over error when a second pane did not start a new load.
      if (initial !== before && isVisibleWindow()) {
        recordFailure(chatFailureReason(initial.readRefusal))
      }
      return () => {
        disposed = true
        release()
      }
    }
    ownsActive = true
    activeChatOpens.add(sessionId)
    const watch = createOpenPaintWatch({
      startedAt,
      onResult: (band) => (band ? send({ kind: 'chat', band }) : recordFailure('timed_out')),
      onDispose: release
    })
    const inspect = (): void => {
      if (watch.isSettled()) {
        return
      }
      const state = owner.getSnapshot().state
      if (state.status === 'ready') {
        // Remove the listener on first ready so subsequent messages add zero work.
        stopOwner()
        watch.schedulePaint()
      } else if (state.status === 'error') {
        watch.finishIfVisible(() => recordFailure(chatFailureReason(state.readRefusal)))
      }
    }
    if (initial.status === 'ready') {
      watch.schedulePaint()
    } else {
      unsubscribeOwner = owner.subscribe(inspect)
    }
    return () => {
      disposed = true
      watch.dispose()
      release()
    }
  }
}

function observeWorkspaceLongTasks(startedAt: number): (() => WorkspaceLongTaskBand) | undefined {
  if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
    return undefined
  }
  let longest = 0
  const collect = (entries: PerformanceEntry[]): void => {
    for (const { startTime, duration } of entries) {
      if (startTime + duration > startedAt) {
        longest = Math.max(longest, duration)
      }
    }
  }
  const observer = new PerformanceObserver((list) => collect(list.getEntries()))
  observer.observe({ type: 'longtask' })
  return () => {
    collect(observer.takeRecords())
    observer.disconnect()
    return longest >= 200 ? '200ms_plus' : longest >= 50 ? '50_199ms' : 'none'
  }
}

/** Captures start time and first-open state before a user workspace switch; returns a completion handler. */
export function beginWorkspaceOpen(
  workspaceId: string,
  executionHostId: ExecutionHostId | undefined,
  navigationIntent: 'user-open' | undefined
): ((outcome: WorkspaceActivationOutcome) => void) | undefined {
  const send = countOpenSender()
  if (!send || navigationIntent !== 'user-open' || !isVisibleWindow()) {
    return undefined
  }
  const state = useAppStore.getState()
  const targetHostId = executionHostId ?? null
  const activeHostId = state.activeWorkspaceExecutionHostId ?? null
  if (
    state.activeWorktreeId === workspaceId &&
    (!targetHostId || !activeHostId || activeHostId === targetHostId) &&
    state.activePendingCreationId === null
  ) {
    return undefined
  }
  const startedAt = performance.now()
  const first = !state.everActivatedWorktreeIds.has(workspaceId)
  const bucket = workspaceCountBucket(state)
  const lastReactivation = first ? undefined : readLastWindowReactivation()
  const recentFocus = lastReactivation !== undefined && startedAt - lastReactivation <= 2_000

  return (outcome) => {
    if ('refused' in outcome) {
      if (outcome.refused.reason === 'workspace-missing') {
        send({ kind: 'workspace_failed', reason: 'missing' })
      } else if (outcome.refused.reason === 'path-blocked') {
        send({ kind: 'workspace_failed', reason: 'path_blocked' })
      }
      return
    }
    activeWorkspaceWatch?.dispose()
    if (!isWorkspaceStillActive(workspaceId, targetHostId)) {
      return
    }
    // Activation is synchronous. Chromium reports its task after the current turn ends.
    const stopLongTasks = first ? undefined : observeWorkspaceLongTasks(startedAt)
    let longTaskBand: WorkspaceLongTaskBand | undefined
    const watch = createOpenPaintWatch({
      startedAt,
      onResult: (band) => {
        if (!isWorkspaceStillActive(workspaceId, targetHostId)) {
          return
        }
        send(
          band
            ? {
                kind: 'workspace',
                first,
                band,
                ...(bucket ? { workspaceCountBucket: bucket } : {}),
                ...(isSlowWorkspaceOpenBand(band) && longTaskBand ? { longTaskBand } : {}),
                ...(isSlowWorkspaceOpenBand(band) && recentFocus ? { recentFocus } : {})
              }
            : { kind: 'workspace_failed', reason: 'stalled' }
        )
      },
      onDispose: () => {
        longTaskBand = stopLongTasks?.()
        if (activeWorkspaceWatch === watch) {
          activeWorkspaceWatch = null
        }
      }
    })
    activeWorkspaceWatch = watch
    watch.schedulePaint()
  }
}
