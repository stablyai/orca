export type ParsedDaemonArgs = {
  socketPath: string
  tokenPath: string
  pidPath?: string
  launchNonce?: string
  entryPath?: string
  appVersion?: string
  spawnerExecPath?: string
  /** GUI-spawned daemons only — headless serve/SSH daemons must survive session loss. */
  loginSessionWatch?: boolean
  freshDaemonScope?: boolean
  logFilePath?: string
}

const SWITCHES: ReadonlySet<string> = new Set(['--login-session-watch', '--fresh-daemon-scope'])
/** Without a value these are ignored. */
const VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--socket',
  '--token',
  '--log-file',
  '--entry-path',
  '--app-version',
  '--spawner-exec-path'
])
/** Without a value these stop the daemon. */
const REQUIRED_VALUE_FLAGS: ReadonlySet<string> = new Set(['--pid-record', '--launch-nonce'])

/** Each flag's last value, and the switches given. Another Orca version may send flags unknown here: ignored. */
function readFlags(argv: string[]): { values: Map<string, string>; switches: Set<string> } {
  const values = new Map<string, string>()
  const switches = new Set<string>()
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (SWITCHES.has(flag)) {
      switches.add(flag)
    } else if (REQUIRED_VALUE_FLAGS.has(flag) && !value?.trim()) {
      throw new Error(`Daemon argument ${flag} requires a non-empty value`)
    } else if (value && (VALUE_FLAGS.has(flag) || REQUIRED_VALUE_FLAGS.has(flag))) {
      values.set(flag, value)
      i++
    }
  }
  return { values, switches }
}

export function parseArgs(argv: string[]): ParsedDaemonArgs {
  const { values, switches } = readFlags(argv)
  const socketPath = values.get('--socket')
  const tokenPath = values.get('--token')
  if (!socketPath || !tokenPath) {
    throw new Error('Usage: daemon-entry --socket <path> --token <path> [--log-file <path>]')
  }
  const pidPath = values.get('--pid-record')
  const launchNonce = values.get('--launch-nonce')
  if (Boolean(pidPath) !== Boolean(launchNonce)) {
    throw new Error('Daemon PID record path and launch nonce must be provided together')
  }
  const entryPath = values.get('--entry-path')
  const appVersion = values.get('--app-version')
  const spawnerExecPath = values.get('--spawner-exec-path')
  const logFilePath = values.get('--log-file')
  return {
    socketPath,
    tokenPath,
    ...(pidPath ? { pidPath, launchNonce } : {}),
    ...(entryPath ? { entryPath } : {}),
    ...(appVersion ? { appVersion } : {}),
    ...(spawnerExecPath ? { spawnerExecPath } : {}),
    ...(switches.has('--login-session-watch') ? { loginSessionWatch: true } : {}),
    ...(switches.has('--fresh-daemon-scope') ? { freshDaemonScope: true } : {}),
    ...(logFilePath ? { logFilePath } : {})
  }
}
