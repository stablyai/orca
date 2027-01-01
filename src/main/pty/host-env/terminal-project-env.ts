import { PROXY_ENVIRONMENT_KEYS } from '#shared/network/network-proxy'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { addWslEnvKeys, WSLENV_EXCLUDED_KEYS } from '#shared/shell/wsl/wsl-env'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { Store } from '../../persistence/loading-store/store'
import {
  mergeProjectEnvDefaults,
  resolveProjectRuntimeContext
} from '../../runtime/project-context/project-runtime-context-resolver'

function hasProjectSecretStoreMethods(
  store: unknown
): store is Pick<Store, 'getRepo' | 'getProjects' | 'getProjectHostSetups'> {
  return (
    Boolean(store) &&
    typeof store === 'object' &&
    store !== null &&
    'getRepo' in store &&
    typeof store.getRepo === 'function' &&
    'getProjects' in store &&
    typeof store.getProjects === 'function' &&
    'getProjectHostSetups' in store &&
    typeof store.getProjectHostSetups === 'function'
  )
}

// An unchecked name could carry WSLENV syntax, and a pane's own value may be host-only.
function isForwardableWslEnvKey(
  key: string,
  requestedEnv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, string>>
): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && env[key] === requestedEnv[key]
}

const PROXY_ENV_KEY_SET = new Set(PROXY_ENVIRONMENT_KEYS.map((key) => key.toUpperCase()))

/** wsl.exe imports only the variables WSLENV names. */
function forwardProjectEnvToWsl(
  projectEnv: Record<string, string>,
  env: Record<string, string> | undefined
): void {
  if (!env) {
    return
  }
  const keys = Object.keys(projectEnv).filter(
    (key) => key.toUpperCase() !== 'WSLENV' && isForwardableWslEnvKey(key, projectEnv, env)
  )
  if (keys.length > 0) {
    addWslEnvKeys(env, keys)
  }
}

/** Lists allowed launch-request variables in WSLENV with /u so WSL does not pass them back to Windows. */
export function forwardLaunchEnvToWsl(
  requestedEnv: Readonly<Record<string, string>>,
  env: Record<string, string>,
  launch?: {
    agent?: string
    agentEnv?: Readonly<Record<string, string>>
  }
): void {
  const claudeAgentEnv =
    launch?.agent === 'claude' || launch?.agent === 'claude-agent-teams'
      ? launch.agentEnv
      : undefined
  // 显式代理变量会同步到另一个大小写别名，WSL 也需要转发这个合成出来的别名。
  const requested: Record<string, string> = { ...requestedEnv }
  for (const [key, value] of Object.entries(requestedEnv)) {
    const upper = key.toUpperCase()
    if (!PROXY_ENV_KEY_SET.has(upper)) {
      continue
    }
    for (const alias of PROXY_ENVIRONMENT_KEYS) {
      if (alias.toUpperCase() === upper && !Object.hasOwn(requestedEnv, alias)) {
        requested[alias] = value
      }
    }
  }
  const keys = Object.keys(requested)
    .filter((key) => {
      const upper = key.toUpperCase()
      if (
        WSLENV_EXCLUDED_KEYS.has(upper) ||
        upper.startsWith('ORCA_') ||
        !isForwardableWslEnvKey(key, requested, env)
      ) {
        return false
      }
      // Orca's updater override would also stop Claude plugin updates in WSL; forward only the user's own value.
      if (claudeAgentEnv && upper === 'DISABLE_AUTOUPDATER') {
        return readEnvironmentVariable(claudeAgentEnv, key) === env[key]
      }
      return true
    })
    .map((key) => `${key}/u`)
  if (keys.length > 0) {
    addWslEnvKeys(env, keys)
  }
}

export async function resolveTerminalProjectEnv(
  store: unknown,
  worktreeId: string | undefined
): Promise<Record<string, string>> {
  if (!worktreeId || !hasProjectSecretStoreMethods(store)) {
    return {}
  }
  const { env } = await resolveProjectRuntimeContext({
    store,
    repoId: getRepoIdFromWorktreeId(worktreeId),
    principal: { kind: 'user-terminal' },
    stage: 'runtime',
    timeoutMs: 3_500
  })
  return env
}

/** 显式代理变量的大小写别名保持一致；只显式给出一个别名时，另一个别名跟随它。 */
function applyExplicitProxyAliases(
  target: Record<string, string> | undefined,
  explicitEnv: Readonly<Record<string, string>> | undefined
): void {
  if (!target || !explicitEnv) {
    return
  }
  const explicit = new Map<string, string>()
  for (const [key, value] of Object.entries(explicitEnv)) {
    const upper = key.toUpperCase()
    if (!PROXY_ENV_KEY_SET.has(upper)) {
      continue
    }
    // 与 buildLaunchProxyEnv 一致：非 Windows 忽略混合大小写键。
    if (process.platform !== 'win32' && key !== upper && key !== upper.toLowerCase()) {
      continue
    }
    explicit.set(key, value)
  }
  if (explicit.size === 0) {
    return
  }
  const uppers = new Set([...explicit.keys()].map((key) => key.toUpperCase()))
  for (const upper of uppers) {
    const aliases = PROXY_ENVIRONMENT_KEYS.filter((key) => key.toUpperCase() === upper)
    const fallback = [...explicit.entries()].find(([key]) => key.toUpperCase() === upper)?.[1]
    if (fallback === undefined) {
      continue
    }
    for (const key of Object.keys(target)) {
      if (key.toUpperCase() === upper) {
        delete target[key]
      }
    }
    for (const alias of aliases) {
      target[alias] = explicit.get(alias) ?? fallback
    }
  }
}

/** 项目代理要覆盖宿主机环境里生成的全局代理默认值；启动请求显式传入的代理变量仍然优先。 */
function overrideProjectProxyEnv(
  projectEnv: Record<string, string>,
  target: Record<string, string> | undefined,
  explicitEnv: Readonly<Record<string, string>> | undefined
): void {
  if (!target) {
    return
  }
  const explicitProxyKeys = new Set(
    Object.keys(explicitEnv ?? {})
      .filter((key) => {
        const upper = key.toUpperCase()
        if (!PROXY_ENV_KEY_SET.has(upper)) {
          return false
        }
        return process.platform === 'win32' || key === upper || key === upper.toLowerCase()
      })
      .map((key) => key.toUpperCase())
  )
  const projectProxyKeys = Object.keys(projectEnv).filter((key) =>
    PROXY_ENV_KEY_SET.has(key.toUpperCase())
  )
  const overridden = new Set(
    projectProxyKeys.map((key) => key.toUpperCase()).filter((key) => !explicitProxyKeys.has(key))
  )
  if (overridden.size === 0) {
    return
  }
  for (const key of Object.keys(target)) {
    if (overridden.has(key.toUpperCase())) {
      delete target[key]
    }
  }
  for (const key of projectProxyKeys) {
    if (overridden.has(key.toUpperCase())) {
      target[key] = projectEnv[key]
    }
  }
}

/** Adds the project's own variables, which never replace ones the launch already set. */
export function injectTerminalProjectEnv(
  projectEnv: Record<string, string>,
  spawnOptions: { env?: Record<string, string> },
  env: Record<string, string>,
  explicitEnv?: Readonly<Record<string, string>>
): void {
  applyExplicitProxyAliases(spawnOptions.env, explicitEnv)
  applyExplicitProxyAliases(env, explicitEnv)
  mergeProjectEnvDefaults(projectEnv, spawnOptions, env)
  overrideProjectProxyEnv(projectEnv, spawnOptions.env, explicitEnv)
  overrideProjectProxyEnv(projectEnv, env, explicitEnv)
  if (process.platform === 'win32') {
    forwardProjectEnvToWsl(projectEnv, spawnOptions.env)
    forwardProjectEnvToWsl(projectEnv, env)
  }
}
