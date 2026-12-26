import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { hasExplicitTuiLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { hasLocalVersion, installedVersion as readVersion } from './agent-cli-installed-version'
import { bindLocal, localTarget, stable, type LocalAgent } from './agent-cli-local-update'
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

export async function localOffer(
  settings: ReturnType<RuntimeStore['getSettings']>,
  agent: LocalAgent
) {
  if (
    settings.agentCliUpdateMode !== 'auto' ||
    settings.checkAgentCliUpdates === false ||
    settings.agentCliAutoUpdateDefault === 'on' ||
    effectiveAgentCliUpdateMode(settings, getActiveAgentCliPolicy()) !== 'auto' ||
    !isTuiAgentEnabled(agent, settings.disabledTuiAgents) ||
    hasExplicitTuiLaunchCommand(settings, agent) ||
    (agent === 'codex' && (process.platform !== 'darwin' || process.arch !== 'arm64')) ||
    !hasLocalVersion(agent)
  ) {
    return
  }
  const env = await hostShellEnvironment()
  const optOut = agent === 'codex' ? 'DISABLE_UPDATES' : 'OPENCODE_DISABLE_AUTOUPDATE'
  if (env[optOut] || settings.agentDefaultEnv?.[agent]?.[optOut]) {
    return
  }
  const cli = await findOwnAgentCli(agent, settings)
  const installedVersion = cli && (await readVersion(agent, cli, 'cached'))
  if (!cli || !installedVersion || !stable(agent, installedVersion)) {
    return
  }
  const local = await bindLocal(agent, cli).catch(() => null)
  if (!local || (local.version && local.version !== installedVersion)) {
    return
  }
  const targetVersion = await localTarget(agent)
  if (targetVersion && compareAppVersions(targetVersion, installedVersion) > 0) {
    return { local, cli, installedVersion, targetVersion, settings, channel: 'latest' as const }
  }
  return undefined
}
