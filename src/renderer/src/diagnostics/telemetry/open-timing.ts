import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isFinalAgentSessionReadRefusal } from '../../../../shared/agent-session/failures/structured-agent-session-read-refusal'
import type { AgentSessionRefusalReference } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type {
  OpenPerformanceCountInput,
  OpenTimingBand,
  OpenWorkspaceCountBucket
} from '../../../../shared/telemetry/schemas/telemetry-open-performance-schemas'
import type { StructuredAgentSessionReadOwner } from '../../components/native-chat/session/structured/read/structured-agent-session-read-owner-contract'
import type { WorkspaceActivationOutcome } from '../../lib/workspace/activation/worktree-activation-outcome'
import { useAppStore } from '@/store/index'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { WorkspaceNavigationIntent } from '@/lib/workspace/activation/workspace-switch-user-act'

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
): 'unreadable' | 'refused' | 'read_error' {
  return isFinalAgentSessionReadRefusal(refusal) ? 'unreadable' : refusal ? 'refused' : 'read_error'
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
    const initial = owner.getSnapshot().state
    if (initial.status === 'error') {
      // Ignore a carried-over error when a second pane did not start a new load.
      if (initial !== before && isVisibleWindow()) {
        send({ kind: 'chat_failed', reason: chatFailureReason(initial.readRefusal) })
      }
      return () => {}
    }
    let unsubscribeOwner: (() => void) | null = null
    const stopOwner = (): void => {
      unsubscribeOwner?.()
      unsubscribeOwner = null
    }
    activeChatOpens.add(sessionId)
    const watch = createOpenPaintWatch({
      startedAt,
      onResult: (band) =>
        send(band ? { kind: 'chat', band } : { kind: 'chat_failed', reason: 'timed_out' }),
      onDispose: () => {
        stopOwner()
        activeChatOpens.delete(sessionId)
      }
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
        watch.finishIfVisible(() =>
          send({ kind: 'chat_failed', reason: chatFailureReason(state.readRefusal) })
        )
      }
    }
    if (initial.status === 'ready') {
      watch.schedulePaint()
    } else {
      unsubscribeOwner = owner.subscribe(inspect)
    }
    return watch.dispose
  }
}

/** Captures start time and first-open state before a user workspace switch; returns a completion handler. */
export function beginWorkspaceOpen(
  workspaceId: string,
  executionHostId: ExecutionHostId | undefined,
  navigationIntent: WorkspaceNavigationIntent | undefined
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
                ...(bucket ? { workspaceCountBucket: bucket } : {})
              }
            : { kind: 'workspace_failed', reason: 'stalled' }
        )
      },
      onDispose: () => {
        if (activeWorkspaceWatch === watch) {
          activeWorkspaceWatch = null
        }
      }
    })
    activeWorkspaceWatch = watch
    watch.schedulePaint()
  }
}
