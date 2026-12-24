import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RpcMethodName } from '../../../../shared/rpc-contract/rpc-params-catalog.generated'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { openOrchestrationCrewAgent } from '@/lib/agent-session/open/open-agent-message-sender'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  FleetHost,
  FleetHostWorker,
  FleetPool,
  FleetProjectLimit
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { WorkerTransfer } from '../../../../shared/orchestration/transfer/worker-transfer-contract'
import {
  queuedMoveAnswer,
  queuedMoveToast
} from '../../../../shared/orchestration/fleet-dashboard/fleet-queued-move'
import {
  setFleetHostTrust,
  type FleetTrustSetOutcome
} from '../../../../shared/orchestration/fleet-dashboard/fleet-host-trust-set'
import type { HostTrustTier } from '../../../../shared/orchestration/hosts/host-registry-contract'
import { rereadFleetHostRegistry } from './fleet-host-registry'

/** The dialog open now: each destructive or loosening action is confirmed in one. */
export type FleetDialog =
  | { kind: 'drain'; host: FleetHost }
  | { kind: 'budget'; host: FleetHost }
  | { kind: 'trust'; host: FleetHost }
  | { kind: 'move'; host: FleetHost; worker: FleetHostWorker }
  | { kind: 'suspendIdle'; pool: FleetPool }
  | { kind: 'poolBudget'; pool: FleetPool }
  | { kind: 'projectLimit'; project: FleetProjectLimit }
  | { kind: 'useAsWorker'; host: FleetHost }
  | { kind: 'stopWorker'; host: FleetHost }
  | { kind: 'removeHost'; host: FleetHost }

/** A refused `orchestration.hostRemove`: `host_busy` means it still runs workers and needs force. */
export type FleetHostRemoveOutcome =
  | { ok: true }
  | { ok: false; code: string | null; reason: string }

export type FleetActions = {
  dialog: FleetDialog | null
  closeDialog: () => void
  /** Runs one coordinator call, toasts its failure, re-reads the snapshot; true when it went through. */
  run: (method: RpcMethodName, params: unknown) => Promise<boolean>
  setAway: (host: FleetHost, expected: boolean) => void
  undrain: (host: FleetHost) => void
  openWorker: (worker: FleetHostWorker) => void
  askDrain: (host: FleetHost) => void
  askBudget: (host: FleetHost) => void
  askTrust: (host: FleetHost) => void
  /** Sets trust on this coordinator, the one whose fleet lists the host, then re-reads the snapshot. */
  setTrust: (host: FleetHost, trust: HostTrustTier) => Promise<FleetTrustSetOutcome>
  askMove: (host: FleetHost, worker: FleetHostWorker) => void
  /** Moves now when the worker rests, else queues it for the turn's end (toasted); true when it went through. */
  move: (dispatchId: string, to: string) => Promise<boolean>
  cancelMove: (worker: FleetHostWorker) => void
  /** Resumes a worker stopped at its usage limit on another saved account (one retry there). */
  continueOn: (worker: FleetHostWorker, accountId: string) => void
  /** The commits and files shared from or to a worker (share, send-files). */
  listTransfers: (dispatchId: string) => Promise<WorkerTransfer[]>
  askSuspendIdle: (pool: FleetPool) => void
  askPoolBudget: (pool: FleetPool) => void
  askProjectLimit: (project: FleetProjectLimit) => void
  askUseAsWorker: (host: FleetHost) => void
  askStopWorker: (host: FleetHost) => void
  askRemoveHost: (host: FleetHost) => void
  /** Removes a host that is not live; the refusal comes back for the dialog to show. */
  removeHost: (host: FleetHost, force: boolean) => Promise<FleetHostRemoveOutcome>
}

function failureText(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String(error.message)
  }
  return String(error)
}

function fleetContinueOnState(result: unknown): string {
  return typeof result === 'object' &&
    result !== null &&
    'state' in result &&
    typeof result.state === 'string'
    ? result.state
    : 'failed'
}

/** Owner actions on the fleet; the coordinator refuses them from anyone but a person. */
export function useFleetActions(target: RuntimeClientTarget, reload: () => void): FleetActions {
  const t = useTranslate()
  const [dialog, setDialog] = useState<FleetDialog | null>(null)
  const run = useCallback(
    async (method: RpcMethodName, params: unknown): Promise<boolean> =>
      callRuntimeRpc<unknown>(target, method, params)
        .then(() => true)
        .catch((error: unknown) => {
          toast.error(
            t('fleet.action.failed', 'The coordinator refused: {{reason}}', {
              reason: failureText(error)
            })
          )
          return false
        })
        .finally(() => reload()),
    [reload, t, target]
  )
  const move = useCallback(
    async (dispatchId: string, to: string): Promise<boolean> =>
      callRuntimeRpc(target, 'orchestration.fleetWorkerMove', { dispatch: dispatchId, to })
        .then((result) => {
          const queued = queuedMoveAnswer(result)
          if (queued) {
            const { text, warning } = queuedMoveToast(t, queued)
            if (warning) {
              toast.warning(text, { description: warning })
            } else {
              toast.success(text)
            }
          }
          return true
        })
        .catch((error: unknown) => {
          toast.error(
            t('fleet.action.failed', 'The coordinator refused: {{reason}}', {
              reason: failureText(error)
            })
          )
          return false
        })
        .finally(() => reload()),
    [reload, t, target]
  )
  return useMemo(
    () => ({
      dialog,
      closeDialog: () => setDialog(null),
      run,
      setAway: (host, expected) =>
        void run('orchestration.fleetHostAway', { host: host.environmentId, expected }),
      undrain: (host) => void run('orchestration.fleetHostUndrain', { host: host.environmentId }),
      openWorker: (worker) =>
        void openOrchestrationCrewAgent(
          {
            partyKey: worker.dispatchId,
            role: 'worker',
            label: worker.title ?? t('components.native-chat.workerDock.worker', 'Worker'),
            agentKind: 'unknown',
            status: worker.status ?? 'unknown',
            openTarget: { kind: 'dispatch', address: `dispatch:${worker.dispatchId}` }
          },
          target
        ),
      askDrain: (host) => setDialog({ kind: 'drain', host }),
      askBudget: (host) => setDialog({ kind: 'budget', host }),
      askTrust: (host) => setDialog({ kind: 'trust', host }),
      setTrust: async (host, trust) =>
        setFleetHostTrust(callRuntimeRpc, target, host.environmentId, trust).finally(() =>
          reload()
        ),
      askMove: (host, worker) => setDialog({ kind: 'move', host, worker }),
      move,
      cancelMove: (worker) =>
        void run('orchestration.fleetWorkerMoveCancel', { dispatch: worker.dispatchId }),
      continueOn: (worker, accountId) =>
        void callRuntimeRpc(target, 'orchestration.fleetWorkerContinueOn', {
          dispatch: worker.dispatchId,
          account: accountId
        })
          .then((result) => {
            const state = fleetContinueOnState(result)
            if (state !== 'switched') {
              toast.warning(
                t('fleet.worker.continueOnNot', 'The worker did not move: {{state}}', { state })
              )
            }
          })
          .catch((error: unknown) =>
            toast.error(
              t('fleet.action.failed', 'The coordinator refused: {{reason}}', {
                reason: failureText(error)
              })
            )
          )
          .finally(reload),
      listTransfers: async (dispatchId) => {
        const result = await callRuntimeRpc(target, 'orchestration.workerTransferList', {
          dispatch: dispatchId
        })
        const transfers =
          typeof result === 'object' && result !== null && 'transfers' in result
            ? result.transfers
            : null
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.workerTransferList answers { transfers: WorkerTransfer[] } (worker-transfer-methods.ts).
        return Array.isArray(transfers) ? (transfers as WorkerTransfer[]) : []
      },
      askSuspendIdle: (pool) => setDialog({ kind: 'suspendIdle', pool }),
      askPoolBudget: (pool) => setDialog({ kind: 'poolBudget', pool }),
      askProjectLimit: (project) => setDialog({ kind: 'projectLimit', project }),
      askUseAsWorker: (host) => setDialog({ kind: 'useAsWorker', host }),
      askStopWorker: (host) => setDialog({ kind: 'stopWorker', host }),
      askRemoveHost: (host) => setDialog({ kind: 'removeHost', host }),
      removeHost: async (host, force) => {
        const outcome = await callHostRemove(target, host, force)
        reload()
        if (outcome.ok) {
          rereadFleetHostRegistry()
          if (target.kind === 'local') {
            // This computer's own pairing went with it: the host list and pickers drop it now.
            void refreshRuntimeEnvironmentCatalog()
          }
        }
        return outcome
      }
    }),
    [dialog, move, reload, run, t, target]
  )
}

async function callHostRemove(
  target: Parameters<typeof callRuntimeRpc>[0],
  host: FleetHost,
  force: boolean
): Promise<FleetHostRemoveOutcome> {
  try {
    await callRuntimeRpc(target, 'orchestration.hostRemove', {
      host: host.environmentId,
      ...(force ? { force: true } : {})
    })
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      code: error instanceof RuntimeRpcCallError ? error.code : null,
      reason: failureText(error)
    }
  }
}
