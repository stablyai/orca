import { createHash } from 'node:crypto'
import { join, win32 } from 'node:path'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { SERVE_LAUNCHD_LABEL_PREFIX } from '../../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'

export type ServeServiceManager = 'launchd' | 'systemd' | 'schtasks'

type ServeServiceFiles = {
  /** launchd label, systemd unit name (with `.service`) or Task Scheduler task name. */
  name: string
  unitPath: string
  logPath: string | null
  content: string
}

export type ServeServiceSpec =
  | (ServeServiceFiles & { manager: 'launchd' | 'systemd' })
  | (ServeServiceFiles & {
      manager: 'schtasks'
      /** A task has no environment or console of its own, so it runs this script. */
      launchScript: { path: string; content: string }
      /** `DOMAIN\user`, the account the task runs as. */
      user: string
    })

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
  /** `DOMAIN\user`: Task Scheduler refuses a bare name outside the user's desktop session. */
  windowsUser?: string | null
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

function profileId(userDataPath: string): string {
  return createHash('sha256').update(userDataPath).digest('hex').slice(0, 8)
}

function profileSuffix(input: ServeServiceInput): string {
  return input.userDataPath === input.defaultUserDataPath ? '' : profileId(input.userDataPath)
}

const SERVICE_MANAGERS: Partial<Record<NodeJS.Platform, ServeServiceManager>> = {
  darwin: 'launchd',
  linux: 'systemd',
  win32: 'schtasks'
}

export function resolveServeServiceManager(platform: NodeJS.Platform): ServeServiceManager | null {
  return SERVICE_MANAGERS[platform] ?? null
}

export function renderServeService(input: ServeServiceInput): ServeServiceSpec {
  const manager = resolveServeServiceManager(input.platform)
  if (!manager) {
    throw new Error(`No service manager support on ${input.platform}`)
  }
  if (manager === 'schtasks') {
    return renderWindowsTask(input)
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

function renderSystemdUnit(argv: string[], env: Record<string, string>): string {
  const environment = Object.entries(env)
    .map(([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`)
    .join('\n')
  // Kill only the supervisor: it stops its server while the terminal daemon survives.
  return `[Unit]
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

// cmd.exe has no way to take these literally in the line the task's script runs.
const CMD_UNSAFE = /["%^\r\n]/

function cmdSafe(value: string): string {
  if (CMD_UNSAFE.test(value)) {
    throw new Error(
      `Cannot put ${JSON.stringify(value)} into the Windows task's script: it holds a quote, a percent sign, a caret or a line break.`
    )
  }
  return value
}

function cmdWord(value: string): string {
  return /[\s&|<>()!]/.test(cmdSafe(value)) ? `"${value}"` : value
}

// A terminal daemon that outlives its server keeps the log it inherited open, and cmd.exe cannot reopen it.
const LOG_SLOTS = ['', '.2', '.3']

/**
 * The task starts with the user's own logon environment, as the desktop app does, so the script sets only the
 * profile. A task has no console, so the output goes to a log, the previous run's kept beside it.
 */
function renderWindowsLaunchScript(input: ServeServiceInput, logPath: string): string {
  const log = cmdSafe(logPath)
  const launch = [input.command, ...serveServiceArgs(input)].map(cmdWord).join(' ')
  return [
    '@echo off',
    // cmd.exe reads the rest of the script in this code page, and the paths need not be ASCII.
    'chcp 65001 >nul',
    `set "ORCA_USER_DATA_PATH=${cmdSafe(input.userDataPath)}"`,
    ...LOG_SLOTS.flatMap((slot) => [
      // The next slot, when the one before could not be rotated away.
      slot
        ? `if exist "%LOG%" set "LOG=${log.replace(/\.log$/, `${slot}.log`)}"`
        : `set "LOG=${log}"`,
      'if exist "%LOG%" move /y "%LOG%" "%LOG%.1" >nul 2>&1'
    ]),
    `call ${launch} > "%LOG%" 2>&1`,
    'exit /b %ERRORLEVEL%',
    ''
  ].join('\r\n')
}

function renderWindowsTask(input: ServeServiceInput): ServeServiceSpec {
  if (!input.windowsUser) {
    throw new Error('The Windows task needs the user it runs as.')
  }
  // Task names are shared by every account on the machine, so even the default profile's carries its path's hash.
  const name = `OrcaServe-${profileId(win32.resolve(input.userDataPath).toLowerCase())}`
  const directory = win32.join(input.userDataPath, 'serve-service')
  const scriptPath = win32.join(directory, `${name}.cmd`)
  const logPath = win32.join(directory, `${name}.log`)
  const user = xml(input.windowsUser)
  // At logon, then every five minutes so a lost server comes back; a second copy is ignored while one runs.
  // 4 keeps CPU, disk and memory priority normal: 5 and 6 lower memory priority, and the default 7 lowers all three.
  const content = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Orca server (orca serve --supervise)</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${user}</UserId>
    </LogonTrigger>
    <TimeTrigger>
      <Repetition>
        <Interval>PT5M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>2000-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(windowsSystem32Binary('conhost.exe'))}</Command>
      <Arguments>--headless &quot;${xml(scriptPath)}&quot;</Arguments>
    </Exec>
  </Actions>
</Task>
`
  return {
    manager: 'schtasks',
    name,
    unitPath: win32.join(directory, `${name}.xml`),
    logPath,
    content,
    launchScript: { path: scriptPath, content: renderWindowsLaunchScript(input, logPath) },
    user: input.windowsUser
  }
}
