import { supportsAgentCliAutoUpdate } from '../runtime/host-runtime-capabilities'
import { managesUpdates } from '../updater/releases/updater-release-policy'
import { basename } from 'node:path'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  effectiveAgentCliUpdateMode,
  agentCliUpdateSettingsForMode
} from '../../shared/updater/agent-cli-update-mode'
import {
  getActiveAgentCliPolicy,
  captureAgentCliPolicy,
  getActivePolicyRefreshState,
  getActiveTeamCapabilities,
  isActiveManagedAuthBlocked
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { hostShellEnvironment } from '../runtime/agent-session/environment/structured-agent-shell-environment'
import { CLAUDE_MANAGED_RUNTIME } from '../claude/managed-runtime/claude-managed-runtime'
import { findOwnAgentCli } from './agent-cli-own-install'
import { isAgentCliAutoUpdateEligible } from './agent-cli-auto-update-admission'

export function cachedTarget() {
  const pin = CLAUDE_MANAGED_RUNTIME.pinWithFreshness?.()
  return pin?.fresh === true ? pin.value?.version : undefined
}

export async function agentCliAutoUpdateOffer(
  settings: ReturnType<RuntimeStore['getSettings']>,
  remote = false
) {
  const targetVersion = cachedTarget()
  const cli = targetVersion && (await findOwnAgentCli('claude', settings))
  if (!cli || !targetVersion) {
    return
  }
  const candidate = {
    remote,
    agent: 'claude',
    settings: {
      ...settings,
      ...agentCliUpdateSettingsForMode(
        effectiveAgentCliUpdateMode(settings, getActiveAgentCliPolicy())
      )
    },
    release: { fresh: true, value: targetVersion },
    userEnv: await hostShellEnvironment()
  }
  const installedVersion = basename(cli.realPath)
  return (await isAgentCliAutoUpdateEligible({ ...candidate, cli, installedVersion }))
    ? { candidate, cli, targetVersion, settings }
    : undefined
}

export function allowed(fence: ReturnType<typeof captureAgentCliPolicy>): boolean {
  const policy = getActiveAgentCliPolicy()
  return (
    fence === captureAgentCliPolicy() &&
    supportsAgentCliAutoUpdate() &&
    getActivePolicyRefreshState() !== 'member' &&
    !isActiveManagedAuthBlocked() &&
    (policy === 'auto' ||
      (policy === 'member' && !managesUpdates(getActiveTeamCapabilities()?.teamPolicy)))
  )
}
