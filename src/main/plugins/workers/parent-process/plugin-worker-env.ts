import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import {
  isBunAotExecutable,
  isBunCompiledExecutable
} from '../../../../shared/runtime/bun-compiled-executable'
import { resolveDesktopBunAotRuntimePath } from '../../../../shared/runtime/desktop-bun-aot-runtime'
import { deleteEnvKeys } from '../../../../shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '../../../../shared/runtime/orcad-internal-child'
import { removeChromiumDisabledSessionBus } from '../../../pty/shell-startup/chromium-session-bus-env'
import {
  buildConfiguredProxyEnv,
  PROXY_ENVIRONMENT_KEYS,
  PROXY_ENV_KEYS
} from '../../../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../../../browser/network/execution-routes/browser-network-proxy-settings-source'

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
  'REQUESTS_CA_BUNDLE'
] as const

// Route names only, never credentials: a worker is third-party code, but a worker that cannot reach
// the network Orca itself was started behind is useless behind a proxy.
const WORKER_PROXY_ENV_ALLOWLIST = ['NODE_USE_ENV_PROXY'] as const

function isProxyKey(key: string): boolean {
  const lowered = key.toLowerCase()
  return PROXY_ENVIRONMENT_KEYS.some((proxyKey) => proxyKey.toLowerCase() === lowered)
}

function isProxyUrlKey(key: string): boolean {
  const lowered = key.toLowerCase()
  return PROXY_ENV_KEYS.some((proxyKey) => proxyKey.toLowerCase() === lowered)
}

/** Whether a proxy value carries a user name or password. A URL that will not parse gets the
 * cautious answer, since a malformed value may still embed credentials in its authority. */
function hasProxyUserinfo(value: string): boolean {
  try {
    const url = new URL(value.includes('://') ? value : `http://${value}`)
    return Boolean(url.username || url.password)
  } catch {
    return true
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
    const value = platform === 'win32' ? windowsLookup.get(key) : baseEnv[key]
    if (value !== undefined) {
      env[key === 'SYSTEMROOT' ? 'SystemRoot' : key] = value
    }
  }
  for (const key of WORKER_PROXY_ENV_ALLOWLIST) {
    const value = platform === 'win32' ? windowsLookup.get(key) : baseEnv[key]
    if (value !== undefined) {
      env[key] = value
    }
  }
  // Keep every proxy spelling the platform inherited, so the worker takes the route Orca was
  // started with rather than reaching the internet directly. Credentials stay out: a proxy login is
  // as much a secret as a token, and the worker is third-party code.
  let inheritedProxyUrl = false
  let inheritedBypassRules = false
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value !== 'string' || !isProxyKey(key) || value.trim() === '') {
      continue
    }
    if (!isProxyUrlKey(key)) {
      // A bypass list is a list of hosts, not a URL: `localhost:8080` would parse as a login if it
      // went through the URL check, so it is copied verbatim.
      inheritedBypassRules = true
      env[key] = value
      continue
    }
    // An inherited proxy, even one held back for its login, still owns the route: the worker must
    // not end up on the Settings proxy instead, which is a different host the user did not pick here.
    inheritedProxyUrl = true
    if (!hasProxyUserinfo(value)) {
      env[key] = value
    }
  }
  // A proxy configured in Settings never reaches this process's environment. Add it only when the
  // worker inherited no proxy route at all: a Settings value landing beside an inherited one under
  // a different spelling would leave the worker on two routes, and the bypass rules would not match.
  if (!inheritedProxyUrl) {
    const settingsProxyEnv = buildConfiguredProxyEnv(readNetworkProxySettings())
    const distributableProxyUrl =
      !settingsProxyEnv.HTTPS_PROXY || !hasProxyUserinfo(settingsProxyEnv.HTTPS_PROXY)
    if (distributableProxyUrl) {
      for (const [key, value] of Object.entries(settingsProxyEnv)) {
        // An inherited bypass list describes hosts that skip Orca's route, so it outranks the
        // Settings one even when no inherited proxy URL survived.
        if (env[key] !== undefined || (inheritedBypassRules && !isProxyUrlKey(key))) {
          continue
        }
        env[key] = value
      }
      if (Object.keys(settingsProxyEnv).length > 0 && env.NODE_USE_ENV_PROXY === undefined) {
        // Node's fetch and http only read the proxy variables when this is on, and a proxy that
        // exists only in Settings has no way to have set it.
        env.NODE_USE_ENV_PROXY = '1'
      }
      if (settingsProxyEnv.HTTPS_PROXY) {
        try {
          if (new URL(settingsProxyEnv.HTTPS_PROXY).protocol === 'socks5:') {
            // Node has no SOCKS support; undici reads a SOCKS route only from this undici-only name.
            env.UNDICI_HTTPS_PROXY = settingsProxyEnv.HTTPS_PROXY
          }
        } catch {
          // A value that will not parse as a URL is not a route Node can use either.
        }
      }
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
  return buildPluginWorkerEnv(process.env, process.platform, userDataPath)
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
  const env = pluginWorkerEnv()
  deleteEnvKeys(env, ['ELECTRON_RUN_AS_NODE', 'BUN_BE_BUN', 'BUN_OPTIONS'])
  return {
    program,
    args: buildOrcaInternalChildArgs('plugin-host-entry'),
    env,
    // Node↔Bun IPC uses JSON serialization; Bun↔Bun keeps advanced serialization.
    serialization: desktopAotRuntime ? 'json' : 'advanced'
  }
}
