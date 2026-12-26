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
import { claudeMacBundleVersion, findOwnAgentCli, type OwnAgentCli } from './agent-cli-own-install'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { installedVersion } from './agent-cli-installed-version'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'
import { readWhenIdle } from './agent-cli-update-gate'
import {
  allowsDirectUpdate,
  directAutoInstall,
  isAgentCliAutoUpdateEligible
} from './agent-cli-auto-update-admission'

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

export async function directAutoOffer(
  agent: 'omp' | 'copilot',
  settings: ReturnType<RuntimeStore['getSettings']>,
  valid: () => boolean
) {
  const probe = await readWhenIdle(agent, async () => {
    const install = await directAutoInstall(agent, settings, valid)
    if (!install || !valid() || !(await allowsDirectUpdate(agent, install.cli.env)) || !valid()) {
      return
    }
    const version = await installedVersion(agent, install.cli)
    if (!version || !/^\d+\.\d+\.\d+$/.test(version) || !valid()) {
      return
    }
    return { ...install, version }
  })
  if (!probe || !valid()) {
    return
  }
  const { cli, stamp, version } = probe
  const source = agentCliUpdateDefinition(agent).latest(version, cli.realPath)
  const { latestAgentCliReleaseWithFreshness } = await import('./agent-cli-latest-release')
  const release = await latestAgentCliReleaseWithFreshness(source)
  const targetVersion = release.value
  if (
    !release.fresh ||
    !targetVersion ||
    !/^\d+\.\d+\.\d+$/.test(targetVersion) ||
    compareAppVersions(version, targetVersion) >= 0
  ) {
    return
  }
  const resolve = async (after: boolean) => {
    const current = await directAutoInstall(agent, settings, after ? undefined : valid)
    return current && (after || current.stamp === stamp) ? current.cli : null
  }
  const admit = async (current: OwnAgentCli, installed: string) => {
    if (installed !== version || !(await allowsDirectUpdate(agent, current.env))) {
      return false
    }
    const latest = await latestAgentCliReleaseWithFreshness(source)
    return latest.fresh && latest.value === targetVersion
  }
  return { cli, targetVersion, installedVersion: version, resolve, admit }
}
