import type { ChildProcess, Serializable, SpawnOptions } from 'node:child_process'
import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import {
  decodeStructuredValue,
  encodeStructuredValue
} from '../../../../shared/runtime/structured-json-codec'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import {
  isBunAotExecutable,
  isBunCompiledExecutable
} from '../../../../shared/runtime/bun-compiled-executable'
import {
  desktopAppResourcesPathEnv,
  resolveDesktopBunAotRuntimePath
} from '../../../../shared/runtime/desktop-bun-aot-runtime'
import {
  firstNonEmptyEnv,
  normalizeProxyUrl,
  PROXY_ENV_KEYS,
  PROXY_ENVIRONMENT_KEYS,
  SYSTEM_PROXY_LOOPBACK_BYPASS,
  withDefaultHttpProxyScheme,
  withExplicitProxyPort
} from '../../../../shared/network/network-proxy'
import { deleteEnvKeys } from '../../../../shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '../../../../shared/runtime/orcad-internal-child'
import { prependOrcaCliDirToChildPath } from '../../../cli/launchers/orca-cli-child-path'
import { removeChromiumDisabledSessionBus } from '../../../pty/shell-startup/chromium-session-bus-env'
import { PLUGIN_HOST_STRUCTURED_IPC_ENV } from '../../../../shared/plugins/workers/plugin-host-protocol'
import {
  PLUGIN_WORKER_ENDS_GROUP,
  PLUGIN_WORKER_PARENT_WATCHDOG_ENV,
  PLUGIN_WORKER_PARENT_WATCHDOG_FD
} from '../child-runtime/plugin-worker-parent-watchdog'

const pluginWorkerStdio = ['ignore', 'pipe', 'pipe', 'ipc'] satisfies SpawnOptions['stdio']

export function pluginWorkerLaunchOptions(
  env: NodeJS.ProcessEnv,
  {
    holdsConnection = false,
    electronFork = process.versions.electron !== undefined,
    backend = process.type !== 'browser' && isDesktopCoreOwnerBackend(),
    platform = process.platform
  }: {
    holdsConnection?: boolean
    electronFork?: boolean
    backend?: boolean
    platform?: NodeJS.Platform
  } = {}
): Pick<SpawnOptions, 'env' | 'stdio' | 'detached' | 'windowsHide'> {
  const windows = platform === 'win32'
  // Electron workers can leave libuv's job without detaching a hidden Windows console.
  if (windows ? !electronFork : !backend && !holdsConnection) {
    return windows
      ? { env, stdio: pluginWorkerStdio, windowsHide: true }
      : { env, stdio: pluginWorkerStdio }
  }
  // Overlapped gives the watchdog an async pipe handle so normal worker exit does not cancel a blocking read.
  return {
    // Its own process group lets Orca end what a connection holder started, even once it is gone.
    detached: windows || holdsConnection,
    ...(windows ? { windowsHide: true } : {}),
    stdio: [...pluginWorkerStdio, windows ? 'overlapped' : 'pipe'],
    env: {
      ...env,
      [PLUGIN_WORKER_PARENT_WATCHDOG_ENV]: `${backend ? 'backend' : '1'}${holdsConnection ? PLUGIN_WORKER_ENDS_GROUP : ''}`
    }
  }
}

export function attachPluginWorkerWatchdogPipe(child: ChildProcess): void {
  const watchdogPipe = child.stdio?.[PLUGIN_WORKER_PARENT_WATCHDOG_FD]
  if (!watchdogPipe) {
    return
  }
  watchdogPipe.on('error', () => {})
  child.once('exit', () => watchdogPipe.destroy())
}

// Allowlist worker environment to exclude shell/CI credentials from third-party code.

const WORKER_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USERPROFILE',
  // Login names (not credentials): Bun-built CLIs like Claude Code key Keychain logins by them.
  'USER',
  'LOGNAME',
  'USERNAME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP',
  // Session socket pointers (not credentials) so git credential helpers and ssh-agent can connect.
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'SSH_AUTH_SOCK',
  // Windows Node/libuv need DLL and system-root lookup variables.
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  // Windows profile folders (paths, not credentials): the `orca` CLI finds the running app under %APPDATA%.
  'APPDATA',
  'LOCALAPPDATA',
  // Windows OpenSSH exits at startup without %ProgramData%.
  'PROGRAMDATA',
  // The profile Orca runs from (a path, not a credential), so a worker's `orca` CLI reaches this app.
  'ORCA_USER_DATA_PATH',
  // The user's TLS trust settings (paths and a flag, not credentials), so corporate CAs verify
  // for Node and for the git, curl and Python requests children a worker runs.
  'NODE_EXTRA_CA_CERTS',
  'NODE_USE_SYSTEM_CA',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'GIT_SSL_CAINFO',
  'GIT_SSL_CAPATH',
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
  // The proxy Orca was started with.
  ...PROXY_ENVIRONMENT_KEYS,
  'NODE_USE_ENV_PROXY'
] as const

const PROXY_URL_KEYS = new Set<string>(PROXY_ENV_KEYS)

function workerProxyUrl(key: string, value: string): string | undefined {
  // Matches the raw text because `new URL` misses the login in values such as `socks5:/user:pass@host`.
  if (value.includes('@')) {
    return undefined
  }
  if (key.toUpperCase() === 'ALL_PROXY') {
    return value
  }
  // Bun throws on a SOCKS URL here, and Node exits on a value without a scheme or with a path.
  const proxyUrl = normalizeProxyUrl(withDefaultHttpProxyScheme(value.trim())).value
  return /^https?:/.test(proxyUrl) ? withExplicitProxyPort(proxyUrl) : undefined
}

/** Keeps a worker's own localhost servers off the inherited proxy. */
function bypassProxyForLoopback(env: Record<string, string>, platform: NodeJS.Platform): void {
  if (!firstNonEmptyEnv(env, PROXY_ENV_KEYS)) {
    return
  }
  const upper = firstNonEmptyEnv(env, ['NO_PROXY', 'no_proxy'])
  const lower = firstNonEmptyEnv(env, ['no_proxy', 'NO_PROXY'])
  const withLoopback = (rules: string | null): string =>
    // Node reads `*` as "bypass everything" only when it stands alone; httpx rejects a bracketed `[::1]`.
    rules === '*' ? rules : [...(rules ? [rules] : []), ...SYSTEM_PROXY_LOOPBACK_BYPASS].join(',')
  env.NO_PROXY = withLoopback(upper)
  if (platform !== 'win32') {
    env.no_proxy = withLoopback(lower)
  }
}

export function buildPluginWorkerEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  userDataPath?: string
): Record<string, string> {
  const env: Record<string, string> = {}
  const windowsLookup = new Map<string, string>()
  if (platform === 'win32') {
    // Fold keys only on Windows; POSIX folding could promote an attacker-set lowercase path.
    for (const [key, value] of Object.entries(baseEnv)) {
      if (typeof value === 'string') {
        windowsLookup.set(key.toUpperCase(), value)
      }
    }
  }
  for (const key of WORKER_ENV_ALLOWLIST) {
    const inherited = platform === 'win32' ? windowsLookup.get(key) : baseEnv[key]
    const value =
      inherited !== undefined && PROXY_URL_KEYS.has(key)
        ? workerProxyUrl(key, inherited)
        : inherited
    if (value !== undefined) {
      env[key === 'SYSTEMROOT' ? 'SystemRoot' : key] = value
    }
  }
  bypassProxyForLoopback(env, platform)
  if (userDataPath) {
    env.ORCA_USER_DATA_PATH = userDataPath
  }
  removeChromiumDisabledSessionBus(env)
  // Workers have no terminal; a git credential prompt would hang or grab the launching terminal.
  env.GIT_TERMINAL_PROMPT = '0'
  env.ELECTRON_RUN_AS_NODE = '1'
  if (isBunCompiledExecutable() && !isBunAotExecutable()) {
    env.BUN_BE_BUN = '1'
  }
  return env
}

/** The environment a worker starts with, naming the profile this Orca runs from. */
export function pluginWorkerEnv(): Record<string, string> {
  if (!hasAppEnvironment()) {
    return buildPluginWorkerEnv()
  }
  const app = getAppEnvironment()
  const userDataPath = app.getPath('userData')
  const env = buildPluginWorkerEnv(process.env, process.platform, userDataPath)
  // Workers, like terminals and agent children, must reach this app's CLI, not a global install.
  const isPackaged = app.isPackaged()
  const cliCommand = prependOrcaCliDirToChildPath(env, {
    isPackaged,
    userDataPath,
    resourcesPath: process.resourcesPath ?? null
  })
  // The packaged macOS and Windows branch only returns the launcher; dev names none, as in terminals.
  if (isPackaged && cliCommand) {
    env.ORCA_CLI_COMMAND = cliCommand
  }
  return env
}

export function resolvePluginHostAotLaunch(): {
  program: string
  args: string[]
  env: Record<string, string>
  serialization: 'json' | 'advanced'
} | null {
  const desktopAotRuntime = isBunAotExecutable() ? null : resolveDesktopBunAotRuntimePath()
  const program = isBunAotExecutable() ? process.execPath : desktopAotRuntime
  if (!program) {
    return null
  }
  const serialization = desktopAotRuntime ? 'json' : 'advanced'
  const env: Record<string, string> = {
    ...pluginWorkerEnv(),
    ...desktopAppResourcesPathEnv(),
    ...(serialization === 'json' ? { [PLUGIN_HOST_STRUCTURED_IPC_ENV]: '1' } : {})
  }
  deleteEnvKeys(env, ['ELECTRON_RUN_AS_NODE', 'BUN_BE_BUN', 'BUN_OPTIONS'])
  env.BUN_OPTIONS = '--smol'
  return {
    program,
    args: buildOrcaInternalChildArgs('plugin-host-entry'),
    env,
    // Node↔Bun IPC uses structured JSON serialization; Bun↔Bun keeps advanced serialization.
    serialization
  }
}

export function encodePluginIpcMessage(message: unknown, structuredJson: boolean): Serializable {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: encodeStructuredValue produces JSON-serializable structures; otherwise message is a PluginEnvelope.
  return (structuredJson ? encodeStructuredValue(message) : message) as Serializable
}

export function decodePluginIpcMessage(raw: unknown, structuredJson: boolean): unknown {
  if (!structuredJson) {
    return raw
  }
  try {
    return decodeStructuredValue(raw)
  } catch {
    return null
  }
}
