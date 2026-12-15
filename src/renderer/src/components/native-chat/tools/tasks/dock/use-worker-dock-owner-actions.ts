import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useCallback, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  workerDockClearable,
  type WorkerDockSnapshot
} from '../../../../../../../shared/orchestration/dock/worker-dock'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError, unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES } from '../../../../../../../shared/orchestration/orchestration-session-caller-codes'
import { createNonSecureContextUuid } from '../../../../../../../shared/identifiers/non-secure-context-uuid'
import type { WorkerDockRowView } from './WorkerDockRow'
import type { WorkerDockStopBlock } from './worker-dock-stop-check'
import {
  readWorkerDockMoveTargets,
  type WorkerDockMove,
  type WorkerDockStart
} from './worker-dock-move'
import { readWorkerStartPlaces } from '../../../../../../../shared/orchestration/fleet-dashboard/worker-move-targets'
import { chatWorkerStartParams } from '../../../../../../../shared/orchestration/fleet-dashboard/worker-start-choices'
import { recalledWorkerStart, recordWorkerStart } from './worker-dock-start-memory'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { useWorkerDockQueuedMoves } from './use-worker-dock-queued-moves'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewGuard
} from '../../../pane/ownership/native-chat-view-memory'

/** A strip failure and the retry of the request that failed; no retry when none applies.
 *  `attempt` names the attempt that failed, the same across its Retries, so focus that left with
 *  one of its lines goes only to that attempt's next line. */
export type WorkerDockFailure = {
  message: string
  retry?: () => void
  attempt?: WorkerDockAttempt
}
/** One owner request and its Retries: the function that runs it, compared only by identity. */
export type WorkerDockAttempt = () => void
const NO_PENDING: ReadonlySet<string> = new Set()
const message = (value: unknown) => (value instanceof Error ? value.message : String(value))
/** A failure no Retry can change, such as a Stop for a worker that has already settled. */
class FinalWorkerDockError extends Error {}
/** A host from before dock moves named no caller: it wants `from`, or refuses the chat named as one. */
function olderHostMoveRefusal(value: unknown): boolean {
  return (
    value instanceof RuntimeRpcCallError &&
    (value.code === ORCHESTRATION_SESSION_CALLER_ERROR_CODES.chatNotDeclarable ||
      (value.code === 'invalid_argument' && value.message.startsWith('from:')))
  )
}

export function useWorkerDockOwnerActions(
  target: RuntimeClientTarget,
  party: string | null | undefined,
  identities: WorkerDockSnapshot['identities'] | undefined,
  /** Read just before each Stop request and each Retry of it, so neither is sent once the
   *  pressed row can't stop. */
  stopBlock?: (row: WorkerDockRowView, party: string) => WorkerDockStopBlock
) {
  const t = useTranslate()
  // Kept with the chat tab: a dock released mid-request returns with those rows still pending.
  const [pending, setPending] = useNativeChatViewGuard('worker-dock-pending', NO_PENDING)
  // Kept with it, so a request failing while the chat is switched away still says why on return. Only the message:
  // Retry stays with the view that made it, whose stop check is current.
  const [kept, setKept] = useNativeChatViewGuard<{ message: string } | null>(
    'worker-dock-failure',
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
  const acknowledge = useCallback(
    async (settlements: { dispatchId: string; settlement: string }[]) => {
      if (!party) {
        return
      }
      for (let offset = 0; offset < settlements.length; offset += 1000) {
        await callRuntimeRpc(target, 'orchestration.workerDockAcknowledge', {
          party,
          settlements: settlements.slice(offset, offset + 1000),
          acknowledged: true
        })
      }
    },
    [party, target]
  )
  const track = useCallback(
    (ids: ReadonlySet<string>, request: () => Promise<unknown>) => {
      const attempt = () => {
        setKept(null)
        setPending((current) => new Set([...current, ...ids]))
        void request()
          .catch((value) => {
            const failed = { message: message(value) }
            setKept(failed)
            setFailedAttempt({
              failure: failed,
              attempt,
              ...(value instanceof FinalWorkerDockError ? {} : { retry: attempt })
            })
          })
          .finally(() =>
            setPending((current) => {
              const left = new Set([...current].filter((id) => !ids.has(id)))
              // Back at the empty default, the kept entry is deleted.
              return left.size === 0 ? NO_PENDING : left
            })
          )
      }
      attempt()
    },
    [setKept, setPending]
  )
  const action = useCallback(
    (row: WorkerDockRowView, kind: 'stop' | 'clear') => {
      // Clear only acknowledges; a row with no settlement has nothing to clear and must not Stop.
      if (!party || (kind === 'clear' && !row.settlement)) {
        return
      }
      const requestId = createNonSecureContextUuid()
      const settlement = kind === 'clear' ? row.settlement : null
      track(new Set([row.id]), () => {
        if (settlement) {
          return acknowledge([{ dispatchId: row.dispatchId, settlement }])
        }
        const block = stopBlock?.(row, party)
        return block
          ? Promise.reject(
              block === 'settled'
                ? new FinalWorkerDockError(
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
    [acknowledge, party, stopBlock, t, target, track]
  )
  const clearAll = useCallback(() => {
    const captured = (identities ?? []).flatMap((row) =>
      workerDockClearable(row) ? [{ dispatchId: row.dispatchId, settlement: row.settlement }] : []
    )
    const capturedDispatches = new Set(captured.map((item) => item.dispatchId))
    const capturedIds = new Set(
      (identities ?? [])
        .filter((row) => capturedDispatches.has(row.dispatchId))
        .map((row) => row.id)
    )
    if (captured.length) {
      track(capturedIds, () => acknowledge(captured))
    }
  }, [acknowledge, identities, track])
  // A move answers once the worker runs elsewhere; until then its row shows as busy. Moves are
  // part of the worker fleet: no Move while its switch is off.
  const fleetOn = useAppStoreFields(
    ['settings'],
    (s) => s.settings?.experimentalWorkerFleet === true
  )
  const openDispatchIds = useMemo(
    () =>
      identities
        ? new Set(identities.filter((row) => !row.settlement).map((row) => row.dispatchId))
        : null,
    [identities]
  )
  const moveOrQueue = useWorkerDockQueuedMoves(target, openDispatchIds, (text) =>
    setKept({ message: text })
  )
  const move = useMemo<WorkerDockMove | null>(
    () =>
      party && fleetOn
        ? {
            loadTargets: async () =>
              readWorkerDockMoveTargets(
                await callRuntimeRpc(target, 'orchestration.workerMoveTargets', {})
              ),
            // No `from`: a chat is never a declarable caller, so the host moves as the Run's coordinator.
            move: (row, to) =>
              track(new Set([row.id]), () =>
                moveOrQueue(row.dispatchId, () =>
                  callRuntimeRpc(target, 'orchestration.workerMove', {
                    dispatch: row.dispatchId,
                    to: to.id
                  }).catch((value: unknown) => {
                    throw olderHostMoveRefusal(value)
                      ? new FinalWorkerDockError(
                          t(
                            'components.native-chat.workerDock.moveNeedsUpdate',
                            "Couldn't move this worker: Orca on the computer that runs this chat needs an update first."
                          )
                        )
                      : value
                  })
                )
              )
          }
        : null,
    [fleetOn, moveOrQueue, party, t, target, track]
  )
  // A person's start as this chat: here, or (fleet on) on a host, any host or a pool's new pod.
  const start = useMemo<WorkerDockStart | null>(
    () =>
      party
        ? {
            // An older coordinator refuses the read with its fleet off: then only here, as before.
            loadPlaces: async () =>
              readWorkerStartPlaces(
                await callRuntimeRpc(target, 'orchestration.workerMoveTargets', {
                  forStart: true
                }).catch(() => null)
              ),
            remembered: () => recalledWorkerStart(party),
            remember: (choice) => recordWorkerStart(party, choice),
            start: async (spec, place) => {
              const params = chatWorkerStartParams(party, spec, place, place.agent)
              const requestId = createNonSecureContextUuid()
              if (target.kind === 'environment') {
                await callRuntimeRpc(target, 'orchestration.chatWorkerStart', params, {
                  orchestrationRequestId: requestId
                })
                return
              }
              unwrapRuntimeRpcResult(
                await window.api.runtime.call({
                  method: 'orchestration.chatWorkerStart',
                  params,
                  orchestration: { contractVersion: ORCHESTRATION_CONTRACT_VERSION, requestId }
                })
              )
            }
          }
        : null,
    [party, target]
  )
  return {
    pending,
    failure,
    dismissFailure: () => setKept(null),
    action,
    clearAll,
    move,
    start
  }
}
