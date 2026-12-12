import { basename } from 'node:path'
import { readDesktopCoreOwner } from '../../shared/backend/desktop-core-owner-switch'
import {
  resolveAgentCliUpdateMode,
  type AgentCliAutoUpdateState
} from '../../shared/updater/agent-cli-update-mode'
import type { Store } from '../persistence/loading-store/store'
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
  releaseAgentCliReservation,
  canRecordAgentCliAttempt,
  readAgentCliAutoUpdateAttempt,
  recordAgentCliAutoUpdateAttempt,
  reconcileAgentCliAutoUpdateAttempts
} from './agent-cli-auto-update-attempts'
import { runAgentCliUpdate } from './agent-cli-update-service'

function allowed(): boolean {
  return (
    readDesktopCoreOwner() === 'main' &&
    (process.platform === 'darwin' || process.platform === 'linux') &&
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
  store: Pick<Store, 'getSettings' | 'updateSettingsAndFlush'>,
  busy: () => boolean,
  changed: (state: AgentCliAutoUpdateState) => void
) {
  let controller: AbortController | undefined
  let recovery: Promise<void> | undefined
  const automatic = () => resolveAgentCliUpdateMode(store.getSettings()) === 'auto' && allowed()
  const implicit = (settings: ReturnType<Store['getSettings']>) =>
    resolveAgentCliUpdateMode(settings) === 'remind' &&
    settings.agentCliUpdateMode === undefined &&
    !settings.agentCliAutoUpdatePromptSeen

  async function offer() {
    const targetVersion = cachedTarget()
    const settings = store.getSettings()
    const cli = targetVersion && (await findOwnAgentCli('claude', settings))
    if (!cli || !targetVersion) {
      return
    }
    const candidate = {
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

  async function claimPrompt() {
    let claimed = false
    const offerNow = implicit(store.getSettings()) && allowed() ? await offer() : undefined
    if (offerNow) {
      await store.updateSettingsAndFlush(
        { agentCliAutoUpdatePromptSeen: true },
        {
          notifyListeners: true,
          shouldUpdate: (current) => {
            claimed =
              current === offerNow.candidate.settings &&
              implicit(current) &&
              allowed() &&
              cachedTarget() === offerNow.targetVersion
            return claimed
          }
        }
      )
    }
    return { claimed }
  }

  async function evaluate() {
    if (!automatic() || controller) {
      return
    }
    controller = new AbortController()
    const { signal } = controller
    try {
      recovery ??= reconcileAgentCliAutoUpdateAttempts().catch((error) => {
        recovery = undefined
        throw error
      })
      await recovery
      if (signal.aborted || busy() || !automatic()) {
        return
      }
      const eligible = await offer()
      if (!eligible) {
        return
      }
      const { candidate, cli, targetVersion } = eligible
      const install = { program: cli.program, channel: await claudeUpdateChannel(cli.env) }
      const valid = () =>
        !signal.aborted &&
        automatic() &&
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
      if (!canRecordAgentCliAttempt(previous, attempt) || !valid()) {
        return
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
          reserved = await recordAgentCliAutoUpdateAttempt(install, attempt)
          return reserved && valid()
        },
        onStart: () => {
          started = true
          changed({ agent: 'claude', status: 'running', targetVersion })
        }
      }).catch(() => ({ ok: false as const, output: 'Update failed' }))
      if (reserved && !started) {
        await releaseAgentCliReservation(install, attempt, previous)
      } else if (started) {
        const outcome = result.ok ? 'succeeded' : 'failed'
        const detail =
          !result.ok && result.output === "Couldn't verify update" ? result.output : 'Update failed'
        const update = { agent: 'claude' as const, targetVersion }
        changed(
          result.ok ? { ...update, status: 'succeeded' } : { ...update, status: 'failed', detail }
        )
        await recordAgentCliAutoUpdateAttempt(install, { ...attempt, outcome })
      }
    } catch (error) {
      if (!signal.aborted) {
        console.warn('[agent-cli-update] Automatic update deferred', error)
      }
    } finally {
      controller = undefined
    }
  }

  return { claimPrompt, evaluate, cancel: () => controller?.abort() }
}
