import {
  isAgentHookWriteAllowed,
  PLUGIN_AGENT_HOOK_TARGETS,
  type AgentHookWriteSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import {
  PRIMARY_AGENT_DIR_ENV_BY_KIND,
  SOURCE_AGENT_DIR_ENV_BY_KIND
} from '../../../shared/agent-launch/catalog/pi-agent-kind'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { resolveMimocodeSourceConfigDir } from '../../ipc/pty/host-env/pi-agent'
import {
  detectLocalTuiAgentCliPresence,
  type LocalCliPresenceByAgent
} from './local-agent-cli-presence'
import {
  DEFAULT_ASYNC_PLUGIN_FS,
  readShellStartupEnvVarAsync,
  type AsyncPluginFs
} from './plugin-agent-hook-fs'

export {
  DEFAULT_ASYNC_PLUGIN_FS,
  writeAtomicFileAsync,
  type AsyncPluginFs
} from './plugin-agent-hook-fs'

export type PluginAgentHookTarget = (typeof PLUGIN_AGENT_HOOK_TARGETS)[number]
const PLUGIN_TARGETS = new Set<string>(PLUGIN_AGENT_HOOK_TARGETS)
export const isPluginAgentHookTarget = (agent: string): agent is PluginAgentHookTarget =>
  PLUGIN_TARGETS.has(agent)

export type PluginAgentHookWriteOutcome =
  | { agent: PluginAgentHookTarget; state: 'installed'; targetPath: string; fallbackUsed?: boolean }
  | {
      agent: PluginAgentHookTarget
      state: 'skipped'
      reason: 'cli_not_found' | 'cli_presence_unknown' | 'hooks_disabled' | 'disallowed'
      detail?: string
    }
  | {
      agent: PluginAgentHookTarget
      state: 'partial' | 'failed'
      targetPath?: string
      detail?: string
    }

const activePluginTargetQueue = new Map<PluginAgentHookTarget, Promise<void>>()

export function runSerializedPluginHookInstall<T>(
  agent: PluginAgentHookTarget,
  run: () => Promise<T>
): Promise<T> {
  const result = (activePluginTargetQueue.get(agent) ?? Promise.resolve()).then(run, run)
  const tail = result.then(
    () => undefined,
    () => undefined
  )
  activePluginTargetQueue.set(agent, tail)
  void tail.finally(() => {
    if (activePluginTargetQueue.get(agent) === tail) {
      activePluginTargetQueue.delete(agent)
    }
  })
  return result
}

export function waitForPendingPluginHookInstalls(
  agents?: readonly PluginAgentHookTarget[]
): Promise<void> {
  const pending = (agents ?? [...activePluginTargetQueue.keys()])
    .map((a) => activePluginTargetQueue.get(a))
    .filter((p): p is Promise<void> => Boolean(p))
  return pending.length ? Promise.all(pending).then(() => undefined) : Promise.resolve()
}

type PluginInstallSettings = Partial<
  Pick<GlobalSettings, 'agentCmdOverrides' | 'agentDefaultEnv'>
> &
  NonNullable<AgentHookWriteSettings>

export type PluginAgentHookInstallOptions = {
  getSettings?: () => PluginInstallSettings | null | undefined
  shouldHydrateShellPath?: boolean
  shouldContinue?: () => boolean
  env?: NodeJS.ProcessEnv
  fs?: AsyncPluginFs
  detectCliPresence?: (
    agents: readonly PluginAgentHookTarget[],
    settings: PluginInstallSettings
  ) => Promise<LocalCliPresenceByAgent<PluginAgentHookTarget>>
}

async function resolveSourceDirAsync(
  agent: Exclude<PluginAgentHookTarget, 'mimo-code'>,
  env: Record<string, string | undefined>,
  fs: AsyncPluginFs
): Promise<string | undefined> {
  if (agent === 'opencode' || agent === 'opencode2') {
    const {
      OPENCODE_CONFIG_DIR: cfg,
      ORCA_OPENCODE_CONFIG_DIR: orca,
      ORCA_OPENCODE_SOURCE_CONFIG_DIR: src
    } = env
    if (cfg && orca && cfg !== orca) {
      return cfg
    }
    return (
      src ??
      (cfg && orca
        ? undefined
        : (cfg ?? (await readShellStartupEnvVarAsync('OPENCODE_CONFIG_DIR', env, fs))))
    )
  }
  const primaryKey = PRIMARY_AGENT_DIR_ENV_BY_KIND[agent]
  const publicDir = env[primaryKey]
  const own = agent === 'omp' ? env.ORCA_OMP_CODING_AGENT_DIR : env.ORCA_PI_CODING_AGENT_DIR
  const other = agent === 'omp' ? env.ORCA_PI_CODING_AGENT_DIR : env.ORCA_OMP_CODING_AGENT_DIR
  return (
    env[SOURCE_AGENT_DIR_ENV_BY_KIND[agent]] ??
    (publicDir && (agent === 'prime-agent' || (publicDir !== own && publicDir !== other))
      ? publicDir
      : await readShellStartupEnvVarAsync(primaryKey, env, fs))
  )
}

export async function installPluginAgentHookAsync(
  agent: PluginAgentHookTarget,
  settings: PluginInstallSettings,
  options: PluginAgentHookInstallOptions = {}
): Promise<PluginAgentHookWriteOutcome> {
  const fs = options.fs ?? DEFAULT_ASYNC_PLUGIN_FS
  const current = (): PluginInstallSettings => options.getSettings?.() ?? settings
  const skip = (): PluginAgentHookWriteOutcome | null => {
    const latest = current()
    if (!isAgentStatusHooksEnabledForAgent(latest, agent)) {
      return { agent, state: 'skipped', reason: 'hooks_disabled' }
    }
    return !isAgentHookWriteAllowed(latest, agent) ||
      (options.shouldContinue && !options.shouldContinue())
      ? { agent, state: 'skipped', reason: 'disallowed' }
      : null
  }
  const pre = skip()
  if (pre) {
    return pre
  }
  const detect =
    options.detectCliPresence ??
    ((agents, s) =>
      detectLocalTuiAgentCliPresence(agents, s, {
        shouldHydrateShellPath: options.shouldHydrateShellPath
      }))
  let presence: LocalCliPresenceByAgent<PluginAgentHookTarget>
  try {
    presence = await detect([agent], current())
  } catch (error) {
    return { agent, state: 'skipped', reason: 'cli_presence_unknown', detail: String(error) }
  }
  const postProbe = skip()
  if (postProbe || presence[agent]?.state !== 'found') {
    const reason = presence[agent]?.state === 'unknown' ? 'cli_presence_unknown' : 'cli_not_found'
    return postProbe ?? { agent, state: 'skipped', reason }
  }
  const latest = current()
  const baseEnv: Record<string, string | undefined> = {
    ...(options.env ?? process.env),
    ...latest.agentDefaultEnv?.[agent]
  }
  return runSerializedPluginHookInstall(agent, async () => {
    const beforeWrite = skip()
    if (beforeWrite) {
      return beforeWrite
    }
    if (agent === 'mimo-code') {
      const { mimoCodeHookService } = await import('../../mimo/hook-service')
      const existingConfigDir = resolveMimocodeSourceConfigDir(
        latest.agentDefaultEnv?.['mimo-code'] ?? {},
        options.env ?? process.env
      )
      return mimoCodeHookService.installStatusFilesAsync({ existingConfigDir, fs })
    }
    if (agent === 'opencode' || agent === 'opencode2') {
      const [{ openCode2HookService, openCodeHookService }, existingConfigDir, shellXdg] =
        await Promise.all([
          import('../../opencode/status-hooks/hook-service'),
          resolveSourceDirAsync(agent, baseEnv, fs),
          readShellStartupEnvVarAsync('XDG_CONFIG_HOME', baseEnv, fs)
        ])
      const svc = agent === 'opencode2' ? openCode2HookService : openCodeHookService
      const defaultConfigDir = resolveOpenCodeConfigDirectory({
        ...baseEnv,
        XDG_CONFIG_HOME: shellXdg ?? baseEnv.XDG_CONFIG_HOME
      })
      return skip() ?? svc.installStatusFilesAsync({ existingConfigDir, defaultConfigDir, fs })
    }
    const [{ piTitlebarExtensionService }, existingAgentDir] = await Promise.all([
      import('../../pi/managed-extensions/titlebar-extension-service'),
      resolveSourceDirAsync(agent, baseEnv, fs)
    ])
    const configDirName = agent === 'omp' ? baseEnv.PI_CONFIG_DIR : undefined
    return (
      skip() ??
      piTitlebarExtensionService.installStatusFilesAsync({
        existingAgentDir,
        kind: agent,
        configDirName,
        fs
      })
    )
  })
}
