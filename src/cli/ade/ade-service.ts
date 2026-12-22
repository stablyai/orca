import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import {
  buildAdeEnvironment,
  resolveAdeProfile,
  isAdePathWithin,
  type AdeProfile,
  type AdeProfileInput
} from './ade-profile'

export type AdeServiceInput = AdeProfileInput & {
  command: string
  /** When set, command is a runtime executable and entry is a direct orcad.js entry point. */
  entry?: string
  systemdUnitDir: string
  memoryMax?: string
  cpuQuota?: string
  tasksMax?: number
  pairing?: boolean
  pairingAddress?: string
}

export async function stageAdeRuntime(
  input: AdeProfileInput & { sourceEntry: string }
): Promise<{ sourceEntry: string; stagedEntry: string; stagedNode: string; runtimeDir: string }> {
  const profile = resolveAdeProfile(input)
  const sourceEntry = resolve(input.sourceEntry)
  if (basename(sourceEntry) !== 'orcad.js') {
    throw new Error(`Runtime source must be an orcad.js file, got ${sourceEntry}`)
  }
  const sourceDir = dirname(sourceEntry)
  const sourceRemoteRoot = dirname(sourceDir)
  const runtimeNodeHash = (await readFile(join(sourceDir, '.runtime-node'), 'utf8')).trim()
  if (!/^[a-f0-9]{64}$/u.test(runtimeNodeHash)) {
    throw new Error(`Runtime package has no valid .runtime-node reference: ${sourceDir}`)
  }
  const sourceNodeDir = join(sourceRemoteRoot, 'runtimes', `node-${runtimeNodeHash}`)
  const stagedPackageDir = join(profile.runtimeDir, 'orcad')
  const stagedNodeDir = join(profile.runtimeDir, 'runtimes', `node-${runtimeNodeHash}`)
  await rm(profile.runtimeDir, { recursive: true, force: true })
  await mkdir(profile.runtimeDir, { recursive: true, mode: 0o700 })
  await cp(sourceDir, stagedPackageDir, { recursive: true, preserveTimestamps: true })
  await cp(sourceNodeDir, stagedNodeDir, { recursive: true, preserveTimestamps: true })
  return {
    sourceEntry,
    stagedEntry: join(stagedPackageDir, 'orcad.js'),
    stagedNode: join(stagedNodeDir, 'bin', 'node'),
    runtimeDir: profile.runtimeDir
  }
}

function systemdQuote(value: string): string {
  const escaped = value.replace(/%/g, '%%')
  return /[\s"'\\;$]/.test(escaped)
    ? `"${escaped.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    : escaped
}

function assertCommandSeparated(command: string, profile: AdeProfile): void {
  if (!isAbsolute(command)) {
    return
  }
  const resolvedCommand = resolve(command)
  for (const officialRoot of [
    join(profile.homeDir, '.orca'),
    join(profile.homeDir, '.orca-remote')
  ]) {
    if (isAdePathWithin(resolvedCommand, officialRoot)) {
      throw new Error(`command must be outside the official Orca directory ${officialRoot}`)
    }
  }
}

function envLines(profile: AdeProfile): string {
  return Object.entries(buildAdeEnvironment(profile))
    .map(([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`)
    .join('\n')
}

export function renderAdeSystemdUnit(input: AdeServiceInput): {
  profile: AdeProfile
  unitPath: string
  content: string
} {
  const profile = resolveAdeProfile(input)
  assertCommandSeparated(input.command, profile)
  if (input.entry && !isAdePathWithin(input.entry, profile.runtimeDir)) {
    throw new Error(
      `runtime-entry must be inside the isolated ADE runtime directory ${profile.runtimeDir}`
    )
  }
  const unitPath = `${input.systemdUnitDir}/${profile.serviceName}`
  const pairingArgs = input.pairing
    ? input.pairingAddress
      ? ['--pairing-address', input.pairingAddress]
      : []
    : ['--no-pairing']
  const args = input.entry
    ? [
        input.command,
        input.entry,
        '--json',
        ...pairingArgs,
        '--port',
        String(profile.port),
        '--bind',
        profile.bind
      ]
    : [
        input.command,
        'serve',
        '--supervise',
        ...pairingArgs,
        '--port',
        String(profile.port),
        '--bind',
        profile.bind,
        '--refuse-public'
      ]
  const content = `[Unit]\nDescription=Persistant ADE isolated Orca runtime\nAfter=network-online.target\nWants=network-online.target\nStartLimitIntervalSec=900\nStartLimitBurst=5\n\n[Service]\nType=simple\nExecStart=${args.map(systemdQuote).join(' ')}\n${envLines(profile)}\nWorkingDirectory=${systemdQuote(profile.rootDir)}\nRestart=on-failure\nRestartSec=10\nTimeoutStopSec=90\nKillMode=process\nNoNewPrivileges=yes\nRestrictSUIDSGID=yes\nLockPersonality=yes\nPrivateTmp=yes\nUMask=0077\nMemoryMax=${input.memoryMax ?? '8G'}\nCPUQuota=${input.cpuQuota ?? '400%'}\nTasksMax=${String(input.tasksMax ?? 1024)}\n\n[Install]\nWantedBy=default.target\n`
  return { profile, unitPath, content }
}

export async function installAdeService(
  input: AdeServiceInput
): Promise<{ unitPath: string; serviceName: string }> {
  const rendered = renderAdeSystemdUnit(input)
  await mkdir(dirname(rendered.unitPath), { recursive: true, mode: 0o700 })
  await mkdir(rendered.profile.rootDir, { recursive: true, mode: 0o700 })
  await writeFile(rendered.unitPath, rendered.content, { mode: 0o600 })
  await run('systemctl', ['--user', 'daemon-reload'])
  // `enable --now` leaves an already-running unit on its old command line after a render update.
  await run('systemctl', ['--user', 'enable', rendered.profile.serviceName])
  await run('systemctl', ['--user', 'restart', rendered.profile.serviceName])
  return { unitPath: rendered.unitPath, serviceName: rendered.profile.serviceName }
}

async function run(command: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited ${String(code)}`))
    )
  })
}

async function runCapture(
  command: string,
  args: string[]
): Promise<{ code: number; output: string }> {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.once('error', reject)
    child.once('exit', (code) => resolve({ code: code ?? 1, output: output.trim() }))
  })
}

export async function readAdeServiceStatus(unitDir: string): Promise<Record<string, unknown>> {
  const profile = resolveAdeProfile()
  const unitPath = `${unitDir}/${profile.serviceName}`
  const result = await runCapture('systemctl', [
    '--user',
    'show',
    profile.serviceName,
    '--property=ActiveState,SubState,MainPID,FragmentPath'
  ])
  return {
    unitPath,
    serviceName: profile.serviceName,
    installed: existsSync(unitPath),
    active: result.code === 0,
    detail: result.output
  }
}

export async function uninstallAdeService(unitDir: string): Promise<Record<string, unknown>> {
  const profile = resolveAdeProfile()
  const unitPath = `${unitDir}/${profile.serviceName}`
  const stop = await runCapture('systemctl', ['--user', 'disable', '--now', profile.serviceName])
  await rm(unitPath, { force: true })
  await run('systemctl', ['--user', 'daemon-reload'])
  return { removed: true, stopped: stop.code === 0, unitPath, serviceName: profile.serviceName }
}

export async function checkAdePort(
  profile: AdeProfile
): Promise<{ reachable: boolean; detail: string }> {
  return await new Promise((resolve) => {
    const socket = createConnection({ host: profile.bind, port: profile.port })
    const finish = (reachable: boolean, detail: string) => {
      socket.destroy()
      resolve({ reachable, detail })
    }
    socket.once('connect', () =>
      finish(true, `${profile.bind}:${String(profile.port)} accepts TCP connections`)
    )
    socket.once('error', (error) =>
      finish(false, error instanceof Error ? error.message : String(error))
    )
    socket.setTimeout(1500, () => finish(false, 'connection timed out'))
  })
}

export async function readAdeServiceUnit(path: string): Promise<string> {
  return await readFile(path, 'utf8')
}
