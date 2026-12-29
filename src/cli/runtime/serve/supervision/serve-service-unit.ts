import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { SERVE_LAUNCHD_LABEL_PREFIX } from '../../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'

export type ServeServiceManager = 'launchd' | 'systemd'

export type ServeServiceSpec = {
  manager: ServeServiceManager
  /** launchd label or systemd unit name (with `.service`). */
  name: string
  unitPath: string
  logPath: string | null
  content: string
}

export type ServeServiceInput = {
  platform: NodeJS.Platform
  homeDir: string
  systemdUnitDir: string
  /** Absolute path of the stable `orca` launcher, never a version-specific executable. */
  command: string
  userDataPath: string
  /** The profile's userData when no override is set; that profile gets the plain name. */
  defaultUserDataPath: string
  path: string
  port?: string | null
  bind?: string | null
  pairingAddress?: string | null
  allowPublic?: boolean
  refusePublic?: boolean
}

/** Service logs must never contain a live pairing offer. */
export function serveServiceArgs(
  input: Pick<
    ServeServiceInput,
    'port' | 'bind' | 'pairingAddress' | 'allowPublic' | 'refusePublic'
  >
): string[] {
  return [
    'serve',
    '--supervise',
    '--no-pairing',
    ...(input.port ? ['--port', input.port] : []),
    ...(input.bind ? ['--bind', input.bind] : []),
    ...(input.pairingAddress ? ['--pairing-address', input.pairingAddress] : []),
    ...(input.allowPublic ? ['--allow-public'] : []),
    ...(input.refusePublic ? ['--refuse-public'] : [])
  ]
}

function profileSuffix(input: ServeServiceInput): string {
  return input.userDataPath === input.defaultUserDataPath
    ? ''
    : createHash('sha256').update(input.userDataPath).digest('hex').slice(0, 8)
}

export function resolveServeServiceManager(platform: NodeJS.Platform): ServeServiceManager | null {
  return platform === 'darwin' ? 'launchd' : platform === 'linux' ? 'systemd' : null
}

export function renderServeService(input: ServeServiceInput): ServeServiceSpec {
  const manager = resolveServeServiceManager(input.platform)
  if (!manager) {
    throw new Error(`No service manager support on ${input.platform}`)
  }
  const suffix = profileSuffix(input)
  // The manager’s environment may resolve a different default profile.
  const env: Record<string, string> = { PATH: input.path, ORCA_USER_DATA_PATH: input.userDataPath }
  const argv = [input.command, ...serveServiceArgs(input)]
  if (manager === 'launchd') {
    const name = suffix ? `${SERVE_LAUNCHD_LABEL_PREFIX}.${suffix}` : SERVE_LAUNCHD_LABEL_PREFIX
    const logPath = join(input.homeDir, 'Library', 'Logs', 'Orca', `${name}.log`)
    return {
      manager,
      name,
      unitPath: join(input.homeDir, 'Library', 'LaunchAgents', `${name}.plist`),
      logPath,
      content: renderLaunchAgent(name, argv, env, logPath)
    }
  }
  const name = suffix ? `orca-serve-${suffix}.service` : 'orca-serve.service'
  return {
    manager,
    name,
    unitPath: join(input.systemdUnitDir, name),
    logPath: null,
    content: renderSystemdUnit(argv, env)
  }
}

function xml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderLaunchAgent(
  label: string,
  argv: string[],
  env: Record<string, string>,
  logPath: string
): string {
  const strings = (values: string[]): string =>
    values.map((value) => `    <string>${xml(value)}</string>`).join('\n')
  const envEntries = Object.entries(env)
    .map(([key, value]) => `    <key>${xml(key)}</key>\n    <string>${xml(value)}</string>`)
    .join('\n')
  // launchd has no start limit; a clean crash-brake exit must stop restarts.
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${strings(argv)}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${envEntries}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ExitTimeOut</key>
  <integer>90</integer>
  <key>StandardOutPath</key>
  <string>${xml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(logPath)}</string>
</dict>
</plist>
`
}

/** systemd's own quoting: double quotes, backslash escapes, and `%` doubled against specifiers. */
export function systemdQuote(value: string): string {
  const escaped = value.replace(/%/g, '%%')
  return /[\s"'\\;$]/.test(escaped)
    ? `"${escaped.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    : escaped
}

export const ORCA_SYSTEMD_UNIT_MARKER = '# Managed by Orca (orca serve service install)'

const STOCK_EXEC_VALUE_FLAGS = new Set(['--port', '--bind', '--pairing-address'])
const STOCK_EXEC_BOOL_FLAGS = new Set(['--allow-public', '--refuse-public'])

const SYSTEMD_TOKEN = /("(?:\\.|[^"\\])*"|[^\s"]+)(?=$|[ \t])/g

function splitSystemdArgs(raw: string): string[] | null {
  const tokens: string[] = []
  let rest = raw.trim()
  while (rest) {
    SYSTEMD_TOKEN.lastIndex = 0
    const match = SYSTEMD_TOKEN.exec(rest)
    if (!match || match.index !== 0) {
      return null
    }
    tokens.push(match[1])
    rest = rest.slice(match[0].length).trimStart()
  }
  return tokens
}

function isStockServeExecStart(value: string): boolean {
  const tokens = splitSystemdArgs(value)
  if (
    !tokens ||
    tokens.length < 4 ||
    tokens.slice(1, 4).join(' ') !== 'serve --supervise --no-pairing'
  ) {
    return false
  }
  for (let i = 4; i < tokens.length;) {
    if (STOCK_EXEC_VALUE_FLAGS.has(tokens[i])) {
      if (!tokens[i + 1]) {
        return false
      }
      i += 2
    } else if (STOCK_EXEC_BOOL_FLAGS.has(tokens[i])) {
      i += 1
    } else {
      return false
    }
  }
  return true
}

function isStockEnvLine(line: string, key: 'PATH' | 'ORCA_USER_DATA_PATH'): boolean {
  const tokens = line.startsWith('Environment=') ? splitSystemdArgs(line.slice(12)) : null
  return (
    tokens !== null &&
    tokens.length === 1 &&
    (tokens[0].startsWith(`${key}=`) || tokens[0].startsWith(`"${key}=`))
  )
}

/** True only for an unmodified unit written by `orca serve service install` (with or without marker). */
export function isStockOrcaSystemdUnit(content: string): boolean {
  const lines = content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  let i = 0
  if (lines[i] === ORCA_SYSTEMD_UNIT_MARKER) {
    i += 1
  }
  const expect = (expected: string): boolean => lines[i++] === expected
  if (
    !expect('[Unit]') ||
    !expect('Description=Orca server (orca serve --supervise)') ||
    !expect('StartLimitIntervalSec=900') ||
    !expect('StartLimitBurst=5') ||
    !expect('') ||
    !expect('[Service]') ||
    !expect('Type=simple')
  ) {
    return false
  }
  const execLine = lines[i++] ?? ''
  if (
    !execLine.startsWith('ExecStart=') ||
    !isStockServeExecStart(execLine.slice('ExecStart='.length))
  ) {
    return false
  }
  if (
    !isStockEnvLine(lines[i++] ?? '', 'PATH') ||
    !isStockEnvLine(lines[i++] ?? '', 'ORCA_USER_DATA_PATH') ||
    !expect('Restart=on-failure') ||
    !expect('RestartSec=10') ||
    !expect('TimeoutStopSec=90') ||
    !expect('KillMode=process')
  ) {
    return false
  }
  if (lines[i] === 'TasksMax=infinity') {
    i += 1
  }
  return (
    expect('') && expect('[Install]') && expect('WantedBy=default.target') && i === lines.length
  )
}

function renderSystemdUnit(argv: string[], env: Record<string, string>): string {
  const environment = Object.entries(env)
    .map(([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`)
    .join('\n')
  // Kill only the supervisor: it stops its server while the terminal daemon survives.
  return `${ORCA_SYSTEMD_UNIT_MARKER}
[Unit]
Description=Orca server (orca serve --supervise)
StartLimitIntervalSec=900
StartLimitBurst=5

[Service]
Type=simple
ExecStart=${argv.map(systemdQuote).join(' ')}
${environment}
Restart=on-failure
RestartSec=10
TimeoutStopSec=90
KillMode=process
TasksMax=infinity

[Install]
WantedBy=default.target
`
}
