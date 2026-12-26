import { useCallback, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type {
  FleetHost,
  FleetHostWorker,
  FleetPool,
  FleetProjectLimit
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  fleetHostAway,
  fleetHostDrain,
  fleetHostSet,
  fleetHostStopWorker,
  fleetHostUndrain,
  fleetHostUseAsWorker,
  fleetPoolSuspendIdle,
  fleetProjectLimitSet,
  fleetWorkerContinueOn,
  fleetWorkerMove,
  fleetWorkerMoveCancel
} from './fleet-operations'
import type { HostTrustTier } from '../../../src/shared/orchestration/hosts/host-registry-contract'
import { setFleetHostTrust } from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-trust-set'
import { fleetTrustChoice } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  queuedMoveAnswer,
  queuedMoveToast
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-queued-move'
import { errorMessage } from '../../../src/shared/errors/error-message'

export type DrainPlan = {
  plan: { dispatchId: string; title: string | null; to: string | null; why: string | null }[]
  jobs: { jobId: string; command: string }[]
}

/** The host budget field one input edits. */
export type BudgetField = 'workerRamMib' | 'workerCpu' | 'maxWorkers'

/** The sheet open now; destructive actions always pass through a confirm. */
export type FleetSheet =
  | { kind: 'host'; host: FleetHost }
  | { kind: 'drain'; host: FleetHost; plan: DrainPlan | null }
  | { kind: 'worker'; host: FleetHost; worker: FleetHostWorker }
  | { kind: 'move'; host: FleetHost; worker: FleetHostWorker }
  | { kind: 'budget'; host: FleetHost }
  | { kind: 'trust'; host: FleetHost }
  | { kind: 'trustOwner'; host: FleetHost }
  | { kind: 'budgetField'; host: FleetHost; field: BudgetField }
  | { kind: 'suspend'; pool: FleetPool }
  | { kind: 'project'; project: FleetProjectLimit }
  | { kind: 'useAsWorker'; host: FleetHost }
  | { kind: 'stopWorker'; host: FleetHost }
  | { kind: 'removeHost'; host: FleetHost }

function budgetParams(host: string, field: BudgetField, value: number | null) {
  switch (field) {
    case 'workerRamMib':
      return { host, workerRamMib: value === null ? null : Math.round(value) }
    case 'workerCpu':
      return { host, workerCpu: value }
    case 'maxWorkers':
      return { host, maxWorkers: value === null ? null : Math.round(value) }
  }
}

export type MobileFleetActions = ReturnType<typeof useMobileFleetActions>

/** Owner actions from the phone; the coordinator refuses them from anyone but a person. */
export function useMobileFleetActions(
  client: RpcClient | null,
  reload: () => void,
  showToast: (message: string) => void
) {
  const t = useMobileTranslation()
  const [sheet, setSheet] = useState<FleetSheet | null>(null)
  const [busy, setBusy] = useState(false)
  const run = useCallback(
    async (call: (client: RpcClient) => Promise<unknown>): Promise<boolean> => {
      if (!client) {
        return false
      }
      setBusy(true)
      try {
        await call(client)
        return true
      } catch (error) {
        showToast(errorMessage(error))
        return false
      } finally {
        setBusy(false)
        reload()
      }
    },
    [client, reload, showToast]
  )
  const close = useCallback(() => setSheet(null), [])
  const askDrain = useCallback(
    (host: FleetHost) => {
      setSheet({ kind: 'drain', host, plan: null })
      if (!client) {
        return
      }
      void fleetHostDrain
        .request(client, { host: host.environmentId, dryRun: true })
        .then((response) => fleetHostDrain.interpret(response))
        .then(
          (plan) => setSheet((s) => (s?.kind === 'drain' ? { ...s, plan } : s)),
          () => setSheet((s) => (s?.kind === 'drain' ? { ...s, plan: { plan: [], jobs: [] } } : s))
        )
    },
    [client]
  )
  return {
    sheet,
    setSheet,
    close,
    busy,
    askDrain,
    drain: (host: FleetHost) =>
      run(async (c) =>
        fleetHostDrain.interpret(await fleetHostDrain.request(c, { host: host.environmentId }))
      ),
    undrain: (host: FleetHost) =>
      run(async (c) =>
        fleetHostUndrain.interpret(await fleetHostUndrain.request(c, { host: host.environmentId }))
      ),
    setAway: (host: FleetHost, expected: boolean) =>
      run(async (c) =>
        fleetHostAway.interpret(
          await fleetHostAway.request(c, { host: host.environmentId, expected })
        )
      ),
    move: (worker: FleetHostWorker, to: string) =>
      run(async (c) => {
        const result = fleetWorkerMove.interpret(
          await fleetWorkerMove.request(c, { dispatch: worker.dispatchId, to })
        )
        const queued = queuedMoveAnswer(result)
        if (queued) {
          const { text, warning } = queuedMoveToast(t, queued)
          showToast(warning ? `${text}. ${warning}` : text)
        }
      }),
    cancelMove: (worker: FleetHostWorker) =>
      run(async (c) =>
        fleetWorkerMoveCancel.interpret(
          await fleetWorkerMoveCancel.request(c, { dispatch: worker.dispatchId })
        )
      ),
    continueOn: (worker: FleetHostWorker, account: string) =>
      run(async (c) => {
        const { state } = fleetWorkerContinueOn.interpret(
          await fleetWorkerContinueOn.request(c, { dispatch: worker.dispatchId, account })
        )
        if (state !== 'switched') {
          showToast(
            t('fleet.worker.continueOnNot', 'The worker did not move: {{state}}', { state })
          )
        }
      }),
    suspendIdle: (pool: FleetPool) =>
      run(async (c) =>
        fleetPoolSuspendIdle.interpret(
          await fleetPoolSuspendIdle.request(c, { pool: pool.pool.name })
        )
      ),
    setBudget: (host: FleetHost, field: BudgetField, value: number | null) =>
      run(async (c) =>
        fleetHostSet.interpret(
          await fleetHostSet.request(c, budgetParams(host.environmentId, field, value))
        )
      ),
    // Sent to this screen's coordinator, the one whose fleet lists the host; a refusal or a tier
    // that did not hold is toasted.
    setTrust: (host: FleetHost, trust: HostTrustTier) =>
      run(async (c) => {
        const outcome = await setFleetHostTrust(
          async (coordinator: RpcClient) =>
            fleetHostSet.interpret(
              await fleetHostSet.request(coordinator, { host: host.environmentId, trust })
            ),
          c,
          host.environmentId,
          trust
        )
        if (outcome.kind === 'refused') {
          throw new Error(
            t('fleet.action.failed', 'The coordinator refused: {{reason}}', {
              reason: outcome.reason
            })
          )
        }
        if (outcome.kind === 'kept') {
          throw new Error(
            t(
              'fleet.trustDialog.kept',
              '{{name}} is still at {{tier}}: the coordinator did not keep the change.',
              { name: host.name, tier: fleetTrustChoice(t, outcome.trust ?? host.trust).label }
            )
          )
        }
      }),
    useAsWorker: (host: FleetHost) =>
      run(async (c) =>
        fleetHostUseAsWorker.interpret(
          await fleetHostUseAsWorker.request(c, { host: host.environmentId })
        )
      ),
    stopWorker: (host: FleetHost) =>
      run(async (c) =>
        fleetHostStopWorker.interpret(
          await fleetHostStopWorker.request(c, { host: host.environmentId })
        )
      ),
    setProjectLimit: (project: FleetProjectLimit, maxWorkers: number | null) =>
      run(async (c) =>
        fleetProjectLimitSet.interpret(
          await fleetProjectLimitSet.request(c, { repo: project.projectKey, maxWorkers })
        )
      )
  }
}
