import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { hasExplicitTuiLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { localHint } from './agent-cli-installed-version'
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
    ? { candidate, cli, program: cli.program, targetVersion, settings, channel, local: undefined }
    : undefined
}

export async function localOffer(
  settings: ReturnType<RuntimeStore['getSettings']>,
  agent: LocalAgent
) {
  const { program, version } = localHint(agent)
  const optOut = agent === 'codex' ? 'DISABLE_UPDATES' : 'OPENCODE_DISABLE_AUTOUPDATE'
  const wrapper = `${homedir()}/.local/lib/node_modules/@openai/codex/bin/codex.js`
  if (
    settings.agentCliUpdateMode !== 'auto' ||
    settings.checkAgentCliUpdates === false ||
    settings.agentCliAutoUpdateDefault === 'on' ||
    effectiveAgentCliUpdateMode(settings, getActiveAgentCliPolicy()) !== 'auto' ||
    !isTuiAgentEnabled(agent, settings.disabledTuiAgents) ||
    hasExplicitTuiLaunchCommand(settings, agent) ||
    (agent === 'codex' && (process.platform !== 'darwin' || process.arch !== 'arm64')) ||
    settings.agentDefaultEnv?.[agent]?.[optOut] ||
    !version ||
    !stable(agent, version) ||
    (await realpath(program).catch(() => null)) !== (agent === 'codex' ? wrapper : program) ||
    (await hostShellEnvironment(true))[optOut]
  ) {
    return
  }
  const targetVersion = await localTarget(agent)
  if (!targetVersion || compareAppVersions(targetVersion, version) <= 0) {
    return
  }
  const discover = async (valid: () => boolean) => {
    const cli = valid() && (await findOwnAgentCli(agent, settings))
    if (!cli || cli.env[optOut] || (await hostShellEnvironment(true))[optOut]) {
      return
    }
    const local = await bindLocal(agent, cli).catch(() => null)
    return local && (!local.version || compareAppVersions(targetVersion, local.version) > 0)
      ? { local, cli }
      : undefined
  }
  return { program, targetVersion, channel: 'latest' as const, discover }
}
