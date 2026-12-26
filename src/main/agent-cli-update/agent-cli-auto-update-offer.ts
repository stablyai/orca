import { basename } from 'node:path'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  effectiveAgentCliUpdateMode,
  agentCliUpdateSettingsForMode
} from '../../shared/updater/agent-cli-update-mode'
import { getActiveAgentCliPolicy } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { hostShellEnvironment } from '../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  CLAUDE_MANAGED_RUNTIME,
  claudePinChannel,
  claudeUpdateChannel
} from '../claude/managed-runtime/claude-managed-runtime'
import { claudeMacBundleVersion, findOwnAgentCli } from './agent-cli-own-install'
import { isAgentCliAutoUpdateEligible } from './agent-cli-auto-update-admission'

export function cachedTarget(channel?: 'latest' | 'stable') {
  const pin = CLAUDE_MANAGED_RUNTIME.pinWithFreshness?.()
  const source = pin?.value && claudePinChannel(pin.value)
  return pin?.fresh && source && (!channel || source === channel) ? pin.value?.version : undefined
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
  const mode = effectiveAgentCliUpdateMode(settings, getActiveAgentCliPolicy())
  const candidate = {
    explicitAuto:
      mode === 'auto' &&
      settings.agentCliUpdateMode === 'auto' &&
      settings.checkAgentCliUpdates !== false &&
      settings.agentCliAutoUpdateDefault !== 'on',
    remote,
    agent: 'claude',
    settings: { ...settings, ...agentCliUpdateSettingsForMode(mode) },
    release: { fresh: true, value: targetVersion },
    userEnv: await hostShellEnvironment()
  }
  const installedVersion = claudeMacBundleVersion(cli.realPath) ?? basename(cli.realPath)
  if (!(await isAgentCliAutoUpdateEligible({ ...candidate, cli, installedVersion }))) {
    return
  }
  const channel = await claudeUpdateChannel(cli.env)
  return cachedTarget(channel) === targetVersion
    ? { candidate, cli, targetVersion, settings, installedVersion, channel }
    : undefined
}
