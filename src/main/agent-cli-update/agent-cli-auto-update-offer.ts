import { isDeepStrictEqual } from 'node:util'
import {
  captureLoginShellEnvironment,
  loginShellEnvironmentRevision
} from '../startup/shell-environment/login-shell-environment'
import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { hasExplicitTuiLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { installedVersion, localHint } from './agent-cli-installed-version'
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
import { agentCliUpdateDefinition } from './agent-cli-update-agents'
import { readWhenIdle } from './agent-cli-update-gate'
import {
  allowsDirectUpdate,
  disablesUpdates,
  directAutoInstall,
  sameDirectFile,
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
    ? { candidate, cli, program: cli.program, targetVersion, settings, channel, local: undefined }
    : undefined
}

export async function localOffer(
  settings: ReturnType<RuntimeStore['getSettings']>,
  agent: LocalAgent | 'omp' | 'copilot',
  current: () => boolean
) {
  if (agent === 'omp' || agent === 'copilot') {
    return directAutoOffer(agent, settings, current)
  }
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

async function readPreference(path: string) {
  const { openLocalRegularFile, readLocalFileBounded } =
    await import('../filesystem/local-file-io/local-regular-file-read').catch(() => {
      throw new Error('Settings reader unavailable')
    })
  const { handle, stats } = await openLocalRegularFile(path)
  try {
    const limit = 1024 * 1024
    if (stats.size > limit) {
      throw new Error('Settings too large')
    }
    return (await readLocalFileBounded(handle, limit, stats.size)).toString()
  } finally {
    await handle.close()
  }
}

async function directAutoOffer(
  agent: 'omp' | 'copilot',
  settings: ReturnType<RuntimeStore['getSettings']>,
  valid: () => boolean
) {
  if (
    (settings.agentCliUpdateMode !== 'auto' || settings.agentCliAutoUpdateDefault === 'on') &&
    getActiveAgentCliPolicy() !== 'auto'
  ) {
    return
  }
  const probe = await readWhenIdle(agent, async () => {
    const revision = loginShellEnvironmentRevision()
    const install = await directAutoInstall(agent, settings, valid)
    if (!install) {
      return
    }
    const { cli } = install
    const raw = await captureLoginShellEnvironment({ cachedOnly: true })
    if (
      raw.status !== 'captured' ||
      disablesUpdates(raw.env) ||
      (agent === 'copilot'
        ? raw.env.COPILOT_HOME || /^(0|false)$/i.test(raw.env.COPILOT_AUTO_UPDATE ?? '')
        : ['OMP_PROFILE', 'PI_PROFILE', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR'].some(
            (k) => raw.env[k] !== undefined && raw.env[k] !== cli.env[k]
          ))
    ) {
      return
    }
    const current = () => revision === loginShellEnvironmentRevision() && valid()
    cli.directCurrent = current
    cli.resolveDirect = async (phase) => {
      if (phase !== 'stamp') {
        if (revision !== loginShellEnvironmentRevision()) {
          return null
        }
        const next =
          phase === 'cached' ? install : await directAutoInstall(agent, settings, current)
        if (
          !next ||
          !isDeepStrictEqual(cli.env, next.cli.env) ||
          !isDeepStrictEqual(cli.version, next.cli.version)
        ) {
          return null
        }
        if (phase === 'after') {
          install.stamp = next.stamp
        } else if (
          next.stamp !== install.stamp ||
          !(await allowsDirectUpdate(agent, cli.env, readPreference))
        ) {
          return null
        }
      }
      return (await sameDirectFile(install)) && (phase === 'stamp' || current()) ? cli : null
    }
    const version = await installedVersion(agent, cli)
    return version ? { cli, version } : undefined
  })
  if (!probe) {
    return
  }
  const { cli, version } = probe
  const source = agentCliUpdateDefinition(agent).latest(version, cli.realPath)
  const { latestAgentCliReleaseWithFreshness } = await import('./agent-cli-latest-release')
  const { fresh, value: targetVersion } = await latestAgentCliReleaseWithFreshness(source)
  if (
    !fresh ||
    !targetVersion ||
    !/^\d+\.\d+\.\d+$/.test(targetVersion) ||
    compareAppVersions(version, targetVersion) >= 0
  ) {
    return
  }
  const admit = async (installed: string) => {
    if (installed !== version) {
      return false
    }
    const latest = await latestAgentCliReleaseWithFreshness(source)
    return latest.fresh && latest.value === targetVersion
  }
  return {
    cli,
    program: cli.program,
    channel: 'latest' as const,
    targetVersion,
    admit,
    local: undefined
  }
}
