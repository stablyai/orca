import type { ChildProcess, ForkOptions, Serializable, SpawnOptions } from 'node:child_process'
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
import { deleteEnvKeys } from '../../../../shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '../../../../shared/runtime/orcad-internal-child'
import { removeChromiumDisabledSessionBus } from '../../../pty/shell-startup/chromium-session-bus-env'
import { PLUGIN_HOST_STRUCTURED_IPC_ENV } from '../../../../shared/plugins/workers/plugin-host-protocol'
import {
  PLUGIN_WORKER_PARENT_WATCHDOG_ENV,
  PLUGIN_WORKER_PARENT_WATCHDOG_FD
} from '../child-runtime/plugin-worker-parent-watchdog'

export const pluginWorkerStdio = ['ignore', 'pipe', 'pipe', 'ipc'] satisfies SpawnOptions['stdio']

export function pluginWorkerForkOptions(
  env: NodeJS.ProcessEnv,
  electron = process.versions.electron !== undefined
): ForkOptions {
  if (process.platform !== 'win32' || !electron) {
    return { env, stdio: pluginWorkerStdio }
  }
  // Electron workers can leave libuv's job without detaching a hidden Windows console.
  // Overlapped gives the watchdog an async pipe handle so normal worker exit does not cancel a blocking read.
  return {
    detached: true,
    stdio: [...pluginWorkerStdio, 'overlapped'],
    env: { ...env, [PLUGIN_WORKER_PARENT_WATCHDOG_ENV]: '1' }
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
  // A test flag, not a credential: swaps the factory plugin's data for fixtures.
  'QUIBO_FIXTURE_MODE',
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
  'REQUESTS_CA_BUNDLE'
] as const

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
    const value = platform === 'win32' ? windowsLookup.get(key) : baseEnv[key]
    if (value !== undefined) {
      env[key === 'SYSTEMROOT' ? 'SystemRoot' : key] = value
    }
  }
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
  const userDataPath = hasAppEnvironment() ? getAppEnvironment().getPath('userData') : undefined
  return {
    ...buildPluginWorkerEnv(process.env, process.platform, userDataPath),
    ...appBuildEnv()
  }
}

/** Which build of the app runs (not credentials), so Quibo can warn when its engine runs older code. */
function appBuildEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  const version = process.env.ORCA_APP_VERSION
  if (version) {
    env.ORCA_APP_VERSION = version
  }
  if (typeof ORCA_BUILD_COMMIT === 'string') {
    env.ORCA_BUILD_COMMIT = ORCA_BUILD_COMMIT
  }
  if (typeof ORCA_BUILD_COMMIT_TIME === 'string' && ORCA_BUILD_COMMIT_TIME) {
    env.ORCA_BUILD_COMMIT_TIME = ORCA_BUILD_COMMIT_TIME
  }
  if (hasAppEnvironment()) {
    env.ORCA_APP_PACKAGED = getAppEnvironment().isPackaged() ? '1' : '0'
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
