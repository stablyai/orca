import { createAgentCliSchedule } from './agent-cli-schedule'
import { ReceiptHistory } from './agent-cli-receipt-history'
import { agentCliAutoUpdateOffer, cachedTarget, directAutoOffer } from './agent-cli-auto-update-offer'
import { allowed, consentWrite } from './agent-cli-consent'
import type { AutoRunRequest } from '../../shared/rpc-contract/host-management/agent-cli-update-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  effectiveAgentCliUpdateMode,
  type AutoUpdateAgent,
  type AgentCliAutoUpdateState
} from '../../shared/updater/agent-cli-update-mode'
import {
  getActiveAgentCliPolicy,
  captureAgentCliPolicy
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { claudeUpdateChannel } from '../claude/managed-runtime/claude-managed-runtime'
import { isAgentCliAutoUpdateEligible } from './agent-cli-auto-update-admission'
import {
  type Receipt,
  readReceipt,
  saveReceipt,
  checkRequest,
  installKey,
  releaseAgentCliReservation,
  canRecordAgentCliAttempt,
  readAgentCliAutoUpdateAttempt,
  recordAgentCliAutoUpdateAttempt,
  reconcileAgentCliAutoUpdateAttempts
} from './agent-cli-auto-update-attempts'
import { runAgentCliUpdate } from './agent-cli-update-service'
import { notifyAgentCliUpdateFinished as announce } from './agent-cli-update-events'

type Fence = ReturnType<typeof captureAgentCliPolicy>

export function createAgentCliAutoUpdate(
  store: Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'>,
  busy: (agent: AutoUpdateAgent) => boolean,
  notify: (state: AgentCliAutoUpdateState) => void
) {
  let controller: AbortController | undefined
  const history = new ReceiptHistory()
  let started = false
  let recovery: Promise<void> | undefined
  let disposed = false
  const automatic = (fence: Fence) =>
    !disposed &&
    history.current() &&
    !consentWrite(store) &&
    effectiveAgentCliUpdateMode(store.getSettings(), getActiveAgentCliPolicy()) === 'auto' &&
    allowed(fence)
  const queued = () => (started ? undefined : controller)
  let active: AutoUpdateAgent = 'claude'
  const schedule = createAgentCliSchedule(
    store,
    automatic,
    sweep,
    queued,
    () => notify({ agent: active, status: 'idle' }),
    recover
  )

  async function sweep(fence: Fence) {
    for (const agent of ['claude', 'omp', 'copilot'] as const) {
      if (!automatic(fence) || controller) {
        return
      }
      try {
        await evaluate(fence, agent)
      } catch (error) {
        console.warn('[agent-cli-update] Scheduled check failed', error)
      }
    }
  }

  async function autoPlan(fence = captureAgentCliPolicy()) {
    const valid = () => !disposed && automatic(fence) && !busy('claude')
    if (!valid()) {
      return null
    }
    if (!cachedTarget()) {
      const { latestAgentCliReleaseWithFreshness } = await import('./agent-cli-latest-release')
      if (!valid()) {
        return null
      }
      await latestAgentCliReleaseWithFreshness({ kind: 'claude' })
    }
    const eligible = valid() && (await agentCliAutoUpdateOffer(store.getSettings(), true))
    return eligible &&
      valid() &&
      eligible.settings === store.getSettings() &&
      cachedTarget() === eligible.targetVersion
      ? { agent: 'claude', targetVersion: eligible.targetVersion }
      : null
  }

  const flights = new Map<string, { request: AutoRunRequest; result: Promise<Receipt> }>()
  async function autoRun(
    request: AutoRunRequest,
    fence = captureAgentCliPolicy()
  ): Promise<Receipt> {
    const flight = flights.get(request.requestId)
    if (flight) {
      checkRequest(flight.request, request)
      return flight.result
    }
    const result = execute(request, fence).finally(() => flights.delete(request.requestId))
    flights.set(request.requestId, { request, result })
    return result
  }

  async function execute(request: AutoRunRequest, fence: Fence): Promise<Receipt> {
    const collision = !!controller
    controller ??= new AbortController()
    try {
      await recover()
      const retained = await readReceipt(request.requestId, !collision, history.root)
      if (retained) {
        checkRequest(retained, request)
        return retained
      }
      const row: Receipt = { ...request, retryUsed: false, outcome: 'deferred' }
      const { agent, retryOfRequestId } = request
      let terminal: Receipt | undefined
      if (!collision && agent === 'claude') {
        terminal = await evaluate(fence, agent, row)
      } else if (!collision && (agent === 'omp' || agent === 'copilot') && retryOfRequestId) {
        const parent = await readReceipt(retryOfRequestId, false, history.root)
        if (
          parent?.agent === agent &&
          parent.outcome === 'failed' &&
          !parent.retryUsed &&
          !parent.retryOfRequestId &&
          parent.targetVersion === request.targetVersion
        ) {
          terminal = await evaluate(fence, agent, row)
        }
      }
      if (terminal && (terminal.outcome === 'failed' || terminal.outcome === 'succeeded')) {
        return terminal
      }
      return await saveReceipt(
        terminal ?? { ...row, outcome: 'deferred' },
        row.outcome === 'pending' && !terminal,
        undefined,
        history
      )
    } finally {
      if (!collision) {
        controller = undefined
      }
    }
  }

  function recover() {
    recovery ??= reconcileAgentCliAutoUpdateAttempts(history).catch((error) => {
      recovery = undefined
      throw error
    })
    return history.resume?.() ?? recovery
  }

  async function evaluate(
    fence: Fence,
    agent: AutoUpdateAgent,
    row?: Receipt
  ): Promise<Receipt | undefined> {
    const changed = row ? undefined : notify
    const authorized = () => !disposed && automatic(fence)
    if (!row && (!authorized() || controller)) {
      return
    }
    controller ??= new AbortController()
    const { signal } = controller
    try {
      await recover()
      const settings = store.getSettings()
      if (
        agent !== 'claude' &&
        (settings.agentCliUpdateMode !== 'auto' || settings.agentCliAutoUpdateDefault === 'on') &&
        getActiveAgentCliPolicy() !== 'auto'
      ) {
        return
      }
      const permitted = () =>
        !signal.aborted && authorized() && store.getSettings() === settings && !busy(agent)
      if (!permitted()) {
        return
      }
      if (!row && agent === 'claude' && !cachedTarget()) {
        const releases = await import('./agent-cli-latest-release')
        if (!permitted()) {
          return
        }
        await releases.latestAgentCliReleaseWithFreshness({ kind: 'claude' })
        if (!permitted()) {
          return
        }
      }
      const eligible =
        agent === 'claude'
          ? await agentCliAutoUpdateOffer(settings, !!row)
          : await directAutoOffer(agent, settings, permitted)
      if (!eligible || !permitted() || (row && row.targetVersion !== eligible.targetVersion)) {
        return
      }
      const { cli, targetVersion } = eligible
      const channel: 'latest' | 'stable' =
        agent === 'claude' ? await claudeUpdateChannel(cli.env) : 'latest'
      const install = { root: history.root, program: cli.program, channel } as const
      const valid = () => permitted() && (agent !== 'claude' || cachedTarget() === targetVersion)
      const attempt = {
        outcome: 'pending' as const,
        highestTargetVersion: targetVersion,
        attemptedAt: Date.now(),
        noticeShown: false
      }
      const previous = await readAgentCliAutoUpdateAttempt(install)
      const retryAt = row?.retryOfRequestId ? previous?.attemptedAt : undefined
      if (retryAt !== undefined) {
        attempt.attemptedAt = Math.max(attempt.attemptedAt, retryAt + 1)
      }
      if (!valid()) {
        return
      }
      if (!canRecordAgentCliAttempt(previous, attempt, retryAt)) {
        return row?.retryOfRequestId ? { ...row, outcome: 'manual' as const } : undefined
      }
      row ??= history.scheduled(agent, targetVersion)
      if (row.outcome === 'deferred') {
        row.installKey = installKey(install)
        row.attemptedAt = attempt.attemptedAt
        row.outcome = 'pending'
        const accepted = await saveReceipt(row, false, retryAt, history)
        if (accepted.outcome !== 'pending') {
          return accepted
        }
      }
      if (!valid()) {
        return
      }
      let reserved = false
      const result = await runAgentCliUpdate(agent, settings, {
        ...('resolve' in eligible ? { resolve: eligible.resolve } : {}),
        valid,
        cli,
        targetVersion,
        signal,
        admit: async (current, installedVersion) => {
          if (!valid()) {
            return false
          }
          const admitted =
            'admit' in eligible
              ? await eligible.admit(current, installedVersion)
              : (await claudeUpdateChannel(current.env)) === install.channel &&
                (await isAgentCliAutoUpdateEligible({
                  ...eligible.candidate,
                  cli: current,
                  installedVersion
                }))
          if (!admitted || !valid()) {
            return false
          }
          reserved = await recordAgentCliAutoUpdateAttempt(install, attempt, retryAt)
          return reserved && valid()
        },
        onStart: () => {
          started = true
          active = agent
          changed?.({ agent, status: 'running', targetVersion })
        }
      }).catch(() => ({ ok: false as const, output: 'Update failed' }))
      if (reserved && !started) {
        await releaseAgentCliReservation(install, attempt, previous)
      } else if (started) {
        const outcome = result.ok ? 'succeeded' : 'failed'
        const detail =
          !result.ok && result.output === "Couldn't verify update" ? result.output : 'Update failed'
        const update = { agent, targetVersion }
        let recorded = false
        const terminal: Receipt = { ...row, outcome }
        const code = detail === 'Update failed' ? 'install' : 'verification'
        const failure = result.ok ? undefined : code
        const info = { previousVersion: eligible.installedVersion, failure } as const
        await history.persist(async () => {
          recorded ||= await recordAgentCliAutoUpdateAttempt(install, { ...attempt, outcome })
          return recorded && saveReceipt(terminal, false, undefined, history, info)
        })
        if (!disposed && allowed(fence)) {
          changed?.(
            result.ok ? { ...update, status: 'succeeded' } : { ...update, status: 'failed', detail }
          )
        }
        return terminal
      }
    } catch (error) {
      if (!changed) {
        throw error
      }
      if (started && !disposed) {
        changed({ agent, status: 'idle' })
      }
      if (!signal.aborted) {
        console.warn('[agent-cli-update] Automatic update deferred', error)
      }
    } finally {
      try {
        if (changed && !started && row?.outcome === 'pending') {
          // A check asked while it held the CLI may have had no read to answer with.
          await saveReceipt(row, false, undefined, history, 'remove').then(() => announce(agent))
        }
      } finally {
        if (changed) {
          controller = undefined
        }
        started = false
      }
    }
    return undefined
  }

  return {
    ...schedule,
    installing: () => started,
    token: () => history.snapshot?.token,
    receipts: () => recover().then(history.read),
    autoPlan,
    autoRun,
    autoResult: async (id: string) =>
      (await readReceipt(id, !controller, history.root).catch(() => null)) ?? null,
    evaluate: (fence = captureAgentCliPolicy()) => sweep(fence),
    dispose: () => {
      disposed = true
      schedule.dispose()
    }
  }
}
