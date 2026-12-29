import { createAgentCliSchedule } from './agent-cli-schedule'
import { ReceiptHistory, supportsRetry } from './agent-cli-receipt-history'
import { admitLocal } from './agent-cli-local-update'
import {
  agentCliAutoUpdateOffer,
  cachedTarget,
  directAutoOffer,
  localOffer
} from './agent-cli-auto-update-offer'
import { allowed, consentWrite } from './agent-cli-consent'
import type { AutoRunRequest } from '../../shared/rpc-contract/host-management/agent-cli-update-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  effectiveAgentCliUpdateMode,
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
  busy: (agent?: AgentCliAutoUpdateState['agent']) => boolean,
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
  let active: AgentCliAutoUpdateState['agent'] = 'claude'
  const idle = () => notify({ agent: active, status: 'idle' })
  const schedule = createAgentCliSchedule(store, automatic, busy, evaluate, queued, idle, recover)

  async function autoPlan(fence = captureAgentCliPolicy()) {
    const valid = () => !disposed && automatic(fence) && !busy()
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
      cachedTarget(eligible.channel) === eligible.targetVersion
      ? { agent: 'claude', targetVersion: eligible.targetVersion }
      : null
  }

  const flights = new Map<string, { request: AutoRunRequest; result: Promise<Receipt> }>()
  async function autoRun(
    request: AutoRunRequest,
    fence = captureAgentCliPolicy()
  ): Promise<Receipt> {
    if (!supportsRetry(request.agent)) {
      throw new Error('Unsupported automatic update')
    }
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
      const agent = collision ? undefined : await history.requestedAgent(row)
      const terminal = agent ? await evaluate(fence, row, agent) : undefined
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
    row?: Receipt,
    agent: AgentCliAutoUpdateState['agent'] = 'claude'
  ): Promise<Receipt | undefined> {
    const changed = row ? undefined : notify
    const authorized = () => !disposed && automatic(fence)
    if (!row && (!authorized() || controller)) {
      return
    }
    controller ??= new AbortController()
    active = agent
    const { signal } = controller
    try {
      await recover()
      if (signal.aborted || !authorized() || (agent === 'claude' && busy())) {
        return
      }
      const settings = store.getSettings()
      const current = () =>
        !signal.aborted && authorized() && !busy(agent) && store.getSettings() === settings
      const eligible =
        agent === 'claude'
          ? await agentCliAutoUpdateOffer(settings, !!row)
          : agent === 'omp' || agent === 'copilot'
            ? await directAutoOffer(settings, agent, current)
            : await localOffer(settings, agent)
      if (
        !eligible ||
        signal.aborted ||
        !authorized() ||
        (row && row.targetVersion !== eligible.targetVersion)
      ) {
        return
      }
      const { targetVersion, channel, program } = eligible
      const install = { root: history.root, program, channel }
      const valid = () =>
        current() && (agent !== 'claude' || cachedTarget(channel) === targetVersion)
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
      if (!canRecordAgentCliAttempt(previous, attempt, retryAt)) {
        return row?.retryOfRequestId && valid() ? { ...row, outcome: 'manual' as const } : undefined
      }
      const source = 'discover' in eligible ? await eligible.discover(valid) : eligible
      if (!source || !valid()) {
        return
      }
      const { cli, local } = source
      row ??= history.scheduled(targetVersion, agent)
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
      let previousVersion: string | undefined
      let reserved = false
      const result = await runAgentCliUpdate(agent, settings, {
        local,
        valid,
        cli,
        targetVersion,
        signal,
        admit: async (current, installedVersion) => {
          if (
            !valid() ||
            !('candidate' in source
              ? (await claudeUpdateChannel(current.env)) === install.channel &&
                (await isAgentCliAutoUpdateEligible({
                  ...source.candidate,
                  cli: current,
                  installedVersion
                }))
              : 'admit' in source
                ? await source.admit(installedVersion)
                : await admitLocal(source.local, installedVersion, targetVersion)) ||
            !valid()
          ) {
            return false
          }
          previousVersion = installedVersion
          reserved = await recordAgentCliAutoUpdateAttempt(install, attempt, retryAt)
          return reserved && valid()
        },
        onStart: () => {
          started = true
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
        const info = previousVersion ? ({ previousVersion, failure } as const) : undefined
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
    evaluate: (fence = captureAgentCliPolicy()) => evaluate(fence),
    dispose: () => {
      disposed = true
      schedule.dispose()
    }
  }
}
