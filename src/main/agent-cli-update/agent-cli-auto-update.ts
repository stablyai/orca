import { agentCliAutoUpdateOffer, cachedTarget, allowed } from './agent-cli-auto-update-offer'
import type { AutoRunRequest } from '../../shared/rpc-contract/host-management/agent-cli-update-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  resolveAgentCliUpdateMode,
  effectiveAgentCliUpdateMode,
  type AgentCliAutoUpdateState
} from '../../shared/updater/agent-cli-update-mode'
import {
  getActiveAgentCliPolicy,
  captureAgentCliPolicy,
  onTeamCapabilitiesInvalidated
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

type Fence = ReturnType<typeof captureAgentCliPolicy>

export function createAgentCliAutoUpdate(
  store: Pick<RuntimeStore, 'getSettings' | 'updateSettingsAndFlush'>,
  busy: () => boolean,
  notify: (state: AgentCliAutoUpdateState) => void
) {
  let controller: AbortController | undefined
  let localController: AbortController | undefined
  let recovery: Promise<void> | undefined
  let current = captureAgentCliPolicy()
  let disposed = false
  const unsubscribe = onTeamCapabilitiesInvalidated(() => {
    if (current !== captureAgentCliPolicy()) {
      current = captureAgentCliPolicy()
      controller?.abort()
      notify({ agent: 'claude', status: 'idle' })
    }
  })
  const automatic = (fence: Fence) =>
    effectiveAgentCliUpdateMode(store.getSettings(), getActiveAgentCliPolicy()) === 'auto' &&
    allowed(fence)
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

  // Host-admin may bypass a personal preference, never the target team policy.
  async function autoPlan(fence = captureAgentCliPolicy()) {
    const valid = () => !disposed && allowed(fence) && !busy()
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
    if (!collision) {
      current = fence
    }
    controller ??= new AbortController()
    try {
      await recover()
      const retained = await readReceipt(request.requestId, true)
      if (retained) {
        checkRequest(retained, request)
        return retained
      }
      const row: Receipt = { ...request, retryUsed: false, outcome: 'deferred' }
      const terminal = collision ? row : await evaluate(fence, row)
      return await saveReceipt(
        terminal ?? { ...row, outcome: 'deferred' },
        row.outcome === 'pending' && !terminal
      )
    } finally {
      if (!collision) {
        controller = undefined
      }
    }
  }

  function recover() {
    recovery ??= reconcileAgentCliAutoUpdateAttempts().catch((error) => {
      recovery = undefined
      throw error
    })
    return recovery
  }

  async function evaluate(fence: Fence, row?: Receipt): Promise<Receipt | undefined> {
    const changed = row ? undefined : notify
    const authorized = () => !disposed && (row ? allowed(fence) : automatic(fence))
    if (!row && (!authorized() || controller)) {
      return
    }
    if (!controller) {
      controller = new AbortController()
      current = fence
      localController = controller
    }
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
      const install = { program: cli.program, channel: await claudeUpdateChannel(cli.env) }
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
      if (row) {
        row.installKey = installKey(install)
        row.attemptedAt = attempt.attemptedAt
        row.outcome = 'pending'
        const accepted = await saveReceipt(row, false, retryAt)
        if (accepted.outcome !== 'pending') {
          return accepted
        }
      }
      if (!valid()) {
        return
      }
      let reserved = false
      let started = false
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
        if (!disposed && allowed(fence)) {
          changed?.(
            result.ok ? { ...update, status: 'succeeded' } : { ...update, status: 'failed', detail }
          )
        }
        if (!(await recordAgentCliAutoUpdateAttempt(install, { ...attempt, outcome }))) {
          throw new Error('CLI attempt write failed')
        }
        return row && { ...row, outcome }
      }
    } catch (error) {
      if (row) {
        throw error
      }
      if (!signal.aborted) {
        console.warn('[agent-cli-update] Automatic update deferred', error)
      }
    } finally {
      if (!row) {
        controller = undefined
        localController = undefined
      }
    }
    return undefined
  }

  return {
    autoPlan,
    autoRun,
    autoResult: async (id: string) =>
      (await readReceipt(id, !flights.has(id)).catch(() => null)) ?? null,
    claimPrompt,
    evaluate: (fence = captureAgentCliPolicy()) => evaluate(fence),
    dispose: () => {
      disposed = true
      unsubscribe()
      controller?.abort()
    },
    cancel: () => localController?.abort()
  }
}
