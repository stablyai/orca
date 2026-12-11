import { isRecord } from './muse-usage-response'

export function isMuseSubscriptionLogin(value: unknown): boolean {
  return isRecord(value) && value.state === 'accountLogin'
}

// Disable session persistence, shell execution, and filesystem writes at the Muse host boundary.
export const MUSE_SERVE_PROBE_ARGS = [
  'serve',
  '--no-session-log',
  '--disable-shell',
  '--disable-write'
] as const

// Minimal allowlist so probe turns cannot inherit production credentials or unrelated secrets.
const ALLOWED_PROBE_ENV_KEYS = new Set(
  [
    'PATH HOME USER LOGNAME SHELL LANG LC_ALL LC_CTYPE TMPDIR TMP TEMP TZ',
    'XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS',
    'USERPROFILE APPDATA LOCALAPPDATA HOMEDRIVE HOMEPATH SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC PATHEXT PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) COMMONPROGRAMFILES',
    'HTTP_PROXY HTTPS_PROXY NO_PROXY SSL_CERT_FILE SSL_CERT_DIR NODE_EXTRA_CA_CERTS REQUESTS_CA_BUNDLE CURL_CA_BUNDLE',
    'MUSE_HOME MUSE_CONFIG_DIR MUSE_DATA_DIR MUSE_CACHE_DIR MUSE_STATE_DIR MUSE_AUTH_PATH'
  ]
    .join(' ')
    .split(' ')
)

/** Builds a minimal sanitized environment for `muse serve` quota probes. */
export function buildSanitizedMuseProbeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && ALLOWED_PROBE_ENV_KEYS.has(key.toUpperCase())) {
      sanitized[key] = value
    }
  }
  sanitized.MUSE_NO_AUTO_UPDATE = '1'
  sanitized.MUSE_LOGIN = '0'
  sanitized.MUSE_LAUNCHER_INSTALL = '0'
  sanitized.MUSE_APPROVAL_MODE = 'denyUnmatched'
  sanitized.NO_COLOR = '1'
  return sanitized
}
