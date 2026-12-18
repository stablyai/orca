import { createAgentCliSchedule } from './agent-cli-schedule'
import { ReceiptHistory } from './agent-cli-receipt-history'
import { agentCliAutoUpdateOffer, cachedTarget } from './agent-cli-auto-update-offer'
import { allowed, consentWrite } from './agent-cli-consent'
import type { AutoRunRequest } from '../../shared/rpc-contract/host-management/agent-cli-update-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  resolveAgentCliUpdateMode,
  effectiveAgentCliUpdateMode,
  type AgentCliAutoUpdateState
} from '../../shared/updater/agent-cli-update-mode'
import {
  getActiveAgentCliPolicy,
  captureAgentCliPolicy
} from '../topo-profiles/cloud-auth/active-team-capabilities'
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
  store: Pick<RuntimeStore, 'getSettings' | 'updateSettingsAndFlush' | 'onSettingsChanged'>,
  busy: () => boolean,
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
  const schedule = createAgentCliSchedule(store, automatic, busy, evaluate, queued, notify, recover)
  const implicit = (settings: ReturnType<RuntimeStore['getSettings']>) =>
    getActiveAgentCliPolicy() === 'member' &&
    resolveAgentCliUpdateMode(settings) === 'remind' &&
    settings.agentCliUpdateMode === undefined &&
    !settings.agentCliAutoUpdatePromptSeen

  async function claimPrompt(fence = captureAgentCliPolicy()) {
    let claimed = false
    const offerNow =
      !disposed && implicit(store.getSettings()) && allowed(fence)
        ? await agentCliAutoUpdateOffer(store.getSettings())
        : undefined
    if (offerNow && !disposed && allowed(fence)) {
      await store.updateSettingsAndFlush?.(
        { agentCliAutoUpdatePromptSeen: true },
        {
          notifyListeners: true,
          shouldUpdate: (current) => {
            claimed =
              !disposed &&
              current === offerNow.settings &&
              implicit(current) &&
              allowed(fence) &&
              cachedTarget() === offerNow.targetVersion
            return claimed
          }
        }
      )
    }
    return { claimed }
  }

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
      const terminal = collision ? row : await evaluate(fence, row)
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

  async function evaluate(fence: Fence, row?: Receipt): Promise<Receipt | undefined> {
    const changed = row ? undefined : notify
    const authorized = () => !disposed && automatic(fence)
    if (!row && (!authorized() || controller)) {
      return
    }
    controller ??= new AbortController()
    const { signal } = controller
    try {
      await recover()
      if (signal.aborted || busy() || !authorized() || (row && row.agent !== 'claude')) {
        return
      }
      const eligible = await agentCliAutoUpdateOffer(store.getSettings(), !!row)
      if (
        !eligible ||
        signal.aborted ||
        !authorized() ||
        (row && row.targetVersion !== eligible.targetVersion)
      ) {
        return
      }
      const { candidate, cli, targetVersion } = eligible
      const channel = await claudeUpdateChannel(cli.env)
      const install = { root: history.root, program: cli.program, channel }
      const valid = () =>
        !signal.aborted &&
        authorized() &&
        !busy() &&
        store.getSettings() === eligible.settings &&
        cachedTarget() === targetVersion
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
      row ??= history.scheduled(targetVersion)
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
      const result = await runAgentCliUpdate('claude', eligible.settings, {
        valid,
        cli,
        targetVersion,
        signal,
        admit: async (current, installedVersion) => {
          if (
            !valid() ||
            (await claudeUpdateChannel(current.env)) !== install.channel ||
            !(await isAgentCliAutoUpdateEligible({
              ...candidate,
              cli: current,
              installedVersion
            })) ||
            !valid()
          ) {
            return false
          }
          reserved = await recordAgentCliAutoUpdateAttempt(install, attempt, retryAt)
          return reserved && valid()
        },
        onStart: () => {
          started = true
          changed?.({ agent: 'claude', status: 'running', targetVersion })
        }
      }).catch(() => ({ ok: false as const, output: 'Update failed' }))
      if (reserved && !started) {
        await releaseAgentCliReservation(install, attempt, previous)
      } else if (started) {
        const outcome = result.ok ? 'succeeded' : 'failed'
        const detail =
          !result.ok && result.output === "Couldn't verify update" ? result.output : 'Update failed'
        const update = { agent: 'claude' as const, targetVersion }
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
        changed({ agent: 'claude', status: 'idle' })
      }
      if (!signal.aborted) {
        console.warn('[agent-cli-update] Automatic update deferred', error)
      }
    } finally {
      try {
        if (changed && !started && row?.outcome === 'pending') {
          // A check asked while it held the CLI may have had no read to answer with.
          await saveReceipt(row, false, undefined, history, 'remove').then(() => announce('claude'))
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
    claimPrompt,
    evaluate: (fence = captureAgentCliPolicy()) => evaluate(fence),
    dispose: () => {
      disposed = true
      schedule.dispose()
    }
  }
}
