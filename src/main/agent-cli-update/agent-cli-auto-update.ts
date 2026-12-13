import { basename } from 'node:path'
import { supportsAgentCliAutoUpdate } from '../runtime/host-runtime-capabilities'
import type { AutoRunRequest } from '../../shared/rpc-contract/host-management/agent-cli-update-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  resolveAgentCliUpdateMode,
  type AgentCliAutoUpdateState
} from '../../shared/updater/agent-cli-update-mode'
import {
  getActivePolicyRefreshState,
  getActiveTeamCapabilities,
  isActiveManagedAuthBlocked
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { managesUpdates } from '../updater/releases/updater-release-policy'
import { hostShellEnvironment } from '../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  CLAUDE_MANAGED_RUNTIME,
  claudeUpdateChannel
} from '../claude/managed-runtime/claude-managed-runtime'
import { findOwnAgentCli } from './agent-cli-own-install'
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

function allowed(): boolean {
  return supportsAgentCliAutoUpdate() && desktopPolicyAllowsCliUpdates()
}

export function desktopPolicyAllowsCliUpdates(): boolean {
  return (
    getActivePolicyRefreshState() !== 'member' &&
    !isActiveManagedAuthBlocked() &&
    !managesUpdates(getActiveTeamCapabilities()?.teamPolicy)
  )
}

function cachedTarget() {
  const pin = CLAUDE_MANAGED_RUNTIME.pinWithFreshness?.()
  return pin?.fresh === true ? pin.value?.version : undefined
}

export function createAgentCliAutoUpdate(
  store: Pick<RuntimeStore, 'getSettings' | 'updateSettingsAndFlush'>,
  busy: () => boolean,
  notify: (state: AgentCliAutoUpdateState) => void
) {
  let controller: AbortController | undefined
  let localController: AbortController | undefined
  let recovery: Promise<void> | undefined
  const automatic = () => resolveAgentCliUpdateMode(store.getSettings()) === 'auto' && allowed()
  const implicit = (settings: ReturnType<RuntimeStore['getSettings']>) =>
    resolveAgentCliUpdateMode(settings) === 'remind' &&
    settings.agentCliUpdateMode === undefined &&
    !settings.agentCliAutoUpdatePromptSeen

  async function offer(remote = false) {
    const targetVersion = cachedTarget()
    const settings = store.getSettings()
    const cli = targetVersion && (await findOwnAgentCli('claude', settings))
    if (!cli || !targetVersion) {
      return
    }
    const candidate = {
      remote,
      agent: 'claude',
      settings,
      release: { fresh: true, value: targetVersion },
      userEnv: await hostShellEnvironment()
    }
    const installedVersion = basename(cli.realPath)
    return (await isAgentCliAutoUpdateEligible({ ...candidate, cli, installedVersion }))
      ? { candidate, cli, targetVersion }
      : undefined
  }

  async function claimPrompt(remote = false) {
    let claimed = false
    const settings = store.getSettings()
    const policy = remote ? desktopPolicyAllowsCliUpdates : allowed
    const offerNow = !remote && implicit(settings) && policy() ? await offer() : undefined
    if (offerNow || (remote && implicit(settings) && policy())) {
      await store.updateSettingsAndFlush?.(
        { agentCliAutoUpdatePromptSeen: true },
        {
          notifyListeners: true,
          shouldUpdate: (current) => {
            claimed =
              current === (offerNow?.candidate.settings ?? settings) &&
              implicit(current) &&
              policy() &&
              (remote || cachedTarget() === offerNow?.targetVersion)
            return claimed
          }
        }
      )
    }
    return { claimed }
  }

  // Host-admin scope authorizes remote requests independently of the host desktop mode.
  async function autoPlan() {
    if (!allowed() || busy()) {
      return null
    }
    if (!cachedTarget()) {
      const { latestAgentCliReleaseWithFreshness } = await import('./agent-cli-latest-release')
      await latestAgentCliReleaseWithFreshness({ kind: 'claude' })
    }
    const eligible = allowed() && !busy() && (await offer(true))
    return eligible ? { agent: 'claude', targetVersion: eligible.targetVersion } : null
  }

  const flights = new Map<string, { request: AutoRunRequest; result: Promise<Receipt> }>()
  async function autoRun(request: AutoRunRequest): Promise<Receipt> {
    const flight = flights.get(request.requestId)
    if (flight) {
      checkRequest(flight.request, request)
      return flight.result
    }
    const result = execute(request).finally(() => flights.delete(request.requestId))
    flights.set(request.requestId, { request, result })
    return result
  }

  async function execute(request: AutoRunRequest): Promise<Receipt> {
    const collision = !!controller
    controller ??= new AbortController()
    try {
      await recover()
      const retained = await readReceipt(request.requestId, true)
      if (retained) {
        checkRequest(retained, request)
        return retained
      }
      const row: Receipt = { ...request, retryUsed: false, outcome: 'deferred' }
      const terminal = collision ? row : await evaluate(row)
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

  async function evaluate(row?: Receipt): Promise<Receipt | undefined> {
    const changed = row ? undefined : notify
    const authorized = row ? allowed : automatic
    if (!row && (!automatic() || controller)) {
      return
    }
    if (!controller) {
      controller = new AbortController()
      localController = controller
    }
    const { signal } = controller
    try {
      await recover()
      if (signal.aborted || busy() || !authorized() || (row && row.agent !== 'claude')) {
        return
      }
      const eligible = await offer(!!row)
      if (!eligible || (row && row.targetVersion !== eligible.targetVersion)) {
        return
      }
      const { candidate, cli, targetVersion } = eligible
      const install = { program: cli.program, channel: await claudeUpdateChannel(cli.env) }
      const valid = () =>
        !signal.aborted &&
        authorized() &&
        !busy() &&
        store.getSettings() === candidate.settings &&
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
      let reserved = false
      let started = false
      const result = await runAgentCliUpdate('claude', candidate.settings, {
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
        changed?.(
          result.ok ? { ...update, status: 'succeeded' } : { ...update, status: 'failed', detail }
        )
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
    evaluate: () => evaluate(),
    cancel: () => localController?.abort()
  }
}
