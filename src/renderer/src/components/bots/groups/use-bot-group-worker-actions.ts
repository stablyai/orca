import { useCallback, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AgentSessionCancelResult } from '#shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { workerDockClearable } from '#shared/orchestration/dock/worker-dock'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { errorMessage } from '#shared/errors/error-message'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewGuard
} from '../../native-chat/pane/ownership/native-chat-view-memory'
import type { WorkerDockRowView } from '../../native-chat/tools/tasks/dock/WorkerDockRow'
import type {
  WorkerDockAttempt,
  WorkerDockFailure
} from '../../native-chat/tools/tasks/dock/use-worker-dock-owner-actions'
import {
  workerDockCanStop,
  workerDockStopBlock
} from '../../native-chat/tools/tasks/dock/worker-dock-stop-check'
import type { BotGroupMemberWorkerData } from './bot-group-worker-dock-merge'

const NO_PENDING: ReadonlySet<string> = new Set()

class FinalGroupWorkerDockError extends Error {}

function collectClearAllBatches(members: readonly BotGroupMemberWorkerData[]): {
  batches: { party: string; settlements: { dispatchId: string; settlement: string }[] }[]
  ids: Set<string>
} {
  const batches: { party: string; settlements: { dispatchId: string; settlement: string }[] }[] = []
  const ids = new Set<string>()
  for (const member of members) {
    if (!member.party) {
      continue
    }
    const settlements = member.workerIdentities.flatMap((row) =>
      workerDockClearable(row) ? [{ dispatchId: row.dispatchId, settlement: row.settlement }] : []
    )
    if (settlements.length > 0) {
      batches.push({ party: member.party, settlements })
      const dispatches = new Set(settlements.map((entry) => entry.dispatchId))
      for (const row of member.workerIdentities) {
        if (dispatches.has(row.dispatchId)) {
          ids.add(row.id)
        }
      }
    }
  }
  return { batches, ids }
}

/** Converts a mutation-adapter `null` or still-running failure into a rejection so group failure tracking and Retry catch it. */
export async function runProviderStop(
  stop: (taskId?: string) => Promise<AgentSessionCancelResult | null>,
  failureMessage: string,
  taskId?: string
): Promise<AgentSessionCancelResult> {
  const result = await stop(taskId)
  if (result === null || result.stillRunning) {
    throw new Error(failureMessage)
  }
  return result
}

/** Runs a targeted provider Stop only while at least one originally captured invocation still matches. */
async function runBoundTargetedProviderStop(
  getMembers: () => readonly BotGroupMemberWorkerData[],
  sessionId: string,
  rowIds: ReadonlySet<string>,
  taskId: string,
  failureMessage: string
): Promise<AgentSessionCancelResult> {
  const liveMember = getMembers().find((entry) => entry.sessionId === sessionId)
  if (!liveMember) {
    return { cancelled: false }
  }
  const liveRows = liveMember.providerRows.filter((entry) => !entry.ended)
  const matching = liveRows.filter((entry) => rowIds.has(entry.id) && entry.providerId === taskId)
  if (matching.length === 0) {
    // Original invocation already finished or was replaced under a reused provider ID.
    return { cancelled: false }
  }
  if (
    !liveMember.stopBackgroundTask ||
    !matching.some((entry) => workerDockCanStop(entry)) ||
    liveRows.some((entry) => !rowIds.has(entry.id) && entry.providerId === taskId)
  ) {
    throw new Error(failureMessage)
  }
  return runProviderStop(liveMember.stopBackgroundTask, failureMessage, taskId)
}

/** Runs an untargeted provider Stop only when no new work appeared after the original attempt. */
async function runBoundUntargetedProviderStop(
  getMembers: () => readonly BotGroupMemberWorkerData[],
  sessionId: string,
  capturedRowIds: ReadonlySet<string>,
  capturedIncomplete: boolean,
  failureMessage: string
): Promise<AgentSessionCancelResult> {
  const liveMember = getMembers().find((entry) => entry.sessionId === sessionId)
  if (!liveMember) {
    return { cancelled: false }
  }
  const liveRows = liveMember.providerRows.filter((entry) => !entry.ended)
  const hasNewListedWork = liveRows.some((entry) => !capturedRowIds.has(entry.id))
  const hasNewUnlistedWork = liveMember.incomplete && !capturedIncomplete
  if (hasNewListedWork || hasNewUnlistedWork) {
    throw new FinalGroupWorkerDockError(failureMessage)
  }
  const hasRemainingOriginalWork =
    capturedRowIds.size > 0
      ? liveRows.some((entry) => capturedRowIds.has(entry.id)) ||
        (capturedIncomplete && liveMember.incomplete)
      : capturedIncomplete
        ? liveMember.incomplete
        : liveMember.offersStopAll
  if (!hasRemainingOriginalWork) {
    return { cancelled: false }
  }
  if (!liveMember.offersStopAll || !liveMember.stopBackgroundTask) {
    throw new Error(failureMessage)
  }
  return runProviderStop(liveMember.stopBackgroundTask, failureMessage)
}

export function collectStopAllTasks(
  members: readonly BotGroupMemberWorkerData[],
  failureMessage: string,
  getMembers: () => readonly BotGroupMemberWorkerData[] = () => members
): (() => Promise<AgentSessionCancelResult>)[] {
  return members.flatMap((member) => {
    if (!member.stopBackgroundTask) {
      return []
    }
    if (member.offersStopAll) {
      const capturedRowIds = new Set(
        member.providerRows.filter((row) => !row.ended).map((row) => row.id)
      )
      const capturedIncomplete = member.incomplete
      return [
        () =>
          runBoundUntargetedProviderStop(
            getMembers,
            member.sessionId,
            capturedRowIds,
            capturedIncomplete,
            failureMessage
          )
      ]
    }
    const rowIdsByProviderId = new Map<string, Set<string>>()
    for (const row of member.providerRows) {
      if (!row.providerId || row.ended || !workerDockCanStop(row)) {
        continue
      }
      let ids = rowIdsByProviderId.get(row.providerId)
      if (!ids) {
        ids = new Set()
        rowIdsByProviderId.set(row.providerId, ids)
      }
      ids.add(row.id)
    }
    return Array.from(
      rowIdsByProviderId,
      ([providerId, rowIds]) =>
        () =>
          runBoundTargetedProviderStop(
            getMembers,
            member.sessionId,
            rowIds,
            providerId,
            failureMessage
          )
    )
  })
}

export function useBotGroupWorkerActions(
  target: RuntimeClientTarget,
  members: readonly BotGroupMemberWorkerData[],
  ownerByRowId: ReadonlyMap<string, BotGroupMemberWorkerData>
) {
  const t = useTranslate()
  const [pending, setPending] = useNativeChatViewGuard('group-worker-dock-pending', NO_PENDING)
  const [stoppingAll, setStoppingAll, readStoppingAll] = useNativeChatViewGuard(
    'group-worker-dock-stopping-all',
    false
  )
  const [kept, setKept] = useNativeChatViewGuard<{ message: string } | null>(
    'group-worker-dock-failure',
    null,
    KEPT_PROMPT_VIEWS
  )
  const [failedAttempt, setFailedAttempt] = useState<{
    failure: object
    attempt: WorkerDockAttempt
    retry?: () => void
  } | null>(null)
  const failure = useMemo<WorkerDockFailure | null>(
    () =>
      kept && {
        message: kept.message,
        ...(failedAttempt?.failure === kept
          ? {
              attempt: failedAttempt.attempt,
              ...(failedAttempt.retry ? { retry: failedAttempt.retry } : {})
            }
          : {})
      },
    [kept, failedAttempt]
  )

  const getMembers = useLatestHandler(() => members)
  const getOwner = useLatestHandler((rowId: string) => ownerByRowId.get(rowId))

  const acknowledge = useCallback(
    async (party: string, settlements: { dispatchId: string; settlement: string }[]) => {
      for (let offset = 0; offset < settlements.length; offset += 1000) {
        await callRuntimeRpc(target, 'orchestration.workerDockAcknowledge', {
          party,
          settlements: settlements.slice(offset, offset + 1000),
          acknowledged: true
        })
      }
    },
    [target]
  )

  const track = useCallback(
    (ids: ReadonlySet<string>, request: () => Promise<unknown>) => {
      const attempt = () => {
        setKept(null)
        setPending((current) => new Set([...current, ...ids]))
        void request()
          .catch((value) => {
            const failed = { message: errorMessage(value) }
            setKept(failed)
            setFailedAttempt({
              failure: failed,
              attempt,
              ...(value instanceof FinalGroupWorkerDockError ? {} : { retry: attempt })
            })
          })
          .finally(() =>
            setPending((current) => {
              const left = new Set([...current].filter((id) => !ids.has(id)))
              return left.size === 0 ? NO_PENDING : left
            })
          )
      }
      attempt()
    },
    [setKept, setPending]
  )

  const onAction = useCallback(
    (row: WorkerDockRowView, kind: 'stop' | 'clear') => {
      const owner = getOwner(row.id)
      if (!owner) {
        return
      }
      if (row.kind !== 'worker' && kind === 'stop') {
        if (!row.providerId || !owner.stopBackgroundTask) {
          return
        }
        const sessionId = owner.sessionId
        const rowIds = new Set([row.id])
        const taskId = row.providerId
        const failureMessage = t('components.native-chat.workerDock.cantStop', "Can't stop now")
        track(new Set([row.id]), () =>
          runBoundTargetedProviderStop(getMembers, sessionId, rowIds, taskId, failureMessage)
        )
        return
      }
      const party = owner.party
      if (!party || (kind === 'clear' && !row.settlement)) {
        return
      }
      const requestId = createNonSecureContextUuid()
      const settlement = kind === 'clear' ? row.settlement : null
      track(new Set([row.id]), () => {
        if (settlement) {
          return acknowledge(party, [{ dispatchId: row.dispatchId, settlement }])
        }
        const liveOwner = getMembers().find((entry) => entry.sessionId === owner.sessionId)
        const block = workerDockStopBlock(row, party, {
          party: liveOwner?.party,
          available: liveOwner?.available ?? false,
          rows: liveOwner?.workerRows ?? new Map(),
          identities: liveOwner?.workerIdentities
        })
        return block
          ? Promise.reject(
              block === 'settled'
                ? new FinalGroupWorkerDockError(
                    t('components.native-chat.workerDock.alreadyStopped', 'Already stopped')
                  )
                : new Error(t('components.native-chat.workerDock.cantStop', "Can't stop now"))
            )
          : callRuntimeRpc(target, 'orchestration.workerDockStop', {
              party,
              dispatch: row.dispatchId,
              requestId
            })
      })
    },
    [acknowledge, getMembers, getOwner, t, target, track]
  )

  const onClearAll = useCallback(() => {
    const { batches, ids } = collectClearAllBatches(getMembers())
    if (batches.length > 0) {
      track(ids, async () => {
        const results = await Promise.allSettled(
          batches.map((batch) => acknowledge(batch.party, batch.settlements))
        )
        const failure = results.find((result) => result.status === 'rejected')
        if (failure) {
          throw failure.reason
        }
      })
    }
  }, [acknowledge, getMembers, track])

  const onStopAll = useCallback(() => {
    if (readStoppingAll()) {
      return
    }
    const failureMessage = t('components.native-chat.workerDock.cantStop', "Can't stop now")
    const tasks = collectStopAllTasks(getMembers(), failureMessage, getMembers)
    if (tasks.length === 0) {
      return
    }
    let remaining = tasks
    const attempt = () => {
      if (readStoppingAll()) {
        return
      }
      const current = remaining
      if (current.length === 0) {
        return
      }
      setKept(null)
      setStoppingAll(true)
      void Promise.allSettled(current.map((run) => run()))
        .then((results) => {
          const rejected: { run: () => Promise<AgentSessionCancelResult>; reason: unknown }[] = []
          for (let index = 0; index < results.length; index++) {
            const result = results[index]
            if (result?.status === 'rejected') {
              rejected.push({ run: current[index], reason: result.reason })
            }
          }
          if (rejected.length > 0) {
            const retryable = rejected.filter(
              (entry) => !(entry.reason instanceof FinalGroupWorkerDockError)
            )
            remaining = retryable.map((entry) => entry.run)
            const failed = { message: errorMessage(rejected[0].reason) }
            setKept(failed)
            setFailedAttempt({
              failure: failed,
              attempt,
              ...(retryable.length > 0 ? { retry: attempt } : {})
            })
          }
        })
        .finally(() => setStoppingAll(false))
    }
    attempt()
  }, [getMembers, readStoppingAll, setKept, setStoppingAll, t])

  return {
    pending,
    stoppingAll,
    failure,
    dismissFailure: () => setKept(null),
    onAction,
    onClearAll,
    onStopAll
  }
}
