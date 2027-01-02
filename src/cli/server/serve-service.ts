import { reenterPackagedElectron } from '../runtime/app-launch/packaged-cli-interpreter'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import type { CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalServePort } from '../runtime/commands/serve-port-flag'
import { getOptionalServeBind, resolveServeBindValue } from '../runtime/commands/serve-bind-flag'
import { getOptionalServeBrowserSidecar } from '../runtime/commands/serve-browser-sidecar-flag'
import {
  ORCA_BROWSER_SIDECAR_ENV,
  parseOrcadBrowserSidecarMode,
  type OrcadBrowserSidecarMode
} from '#shared/remote-runtime/serve-supervisor/orcad-browser-sidecar-config'
import { formatServeServiceInstall, formatServeServiceStatus } from './serve-service-format'
import { resolveLaunchUserDataPath } from '../runtime/profile/launch-user-data-path'
import { getPlatformUserDataPath } from '../runtime/profile/metadata'
import {
  clearServeSupervisorBrake,
  readServeSupervisorBrake
} from '../runtime/serve/supervision/serve-supervisor-brake'
import {
  isStockOrcaSystemdUnit,
  renderServeService,
  resolveServeServiceManager,
  type ServeServiceSpec
} from '../runtime/serve/supervision/serve-service-unit'
import {
  readExistingSystemdUnit,
  writeSystemdUnitSafely
} from '../runtime/serve/supervision/serve-systemd-unit-file'
import { resolveSystemdServeUnitDirectory } from '#shared/remote-runtime/serve-supervisor/systemd-serve-unit-directory'
import { resolveServiceCommand, resolveServicePath } from '../runtime/app-launch/serve-app-launcher'
import {
  removeServeServiceUnit,
  runServeServiceManager,
  type ServeServiceRun
} from '#shared/remote-runtime/serve-supervisor/serve-service-unit-removal'

export type ServeServiceDeps = {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  homeDir: string
  uid: number
  run: ServeServiceRun
}

function defaultDeps(): ServeServiceDeps {
  return {
    platform: process.platform,
    env: process.env,
    homeDir: homedir(),
    uid: process.getuid?.() ?? 0,
    run: runServeServiceManager
  }
}

function requireManager(platform: NodeJS.Platform): void {
  if (!resolveServeServiceManager(platform)) {
    throw new RuntimeClientError(
      'unsupported_platform',
      '`orca serve service` is not available on Windows yet. Run `orca serve` under a service wrapper of your own.'
    )
  }
}

/** Normalize an optional service bind value while preserving the omitted default. */
function resolveServeServiceBind(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) {
    return null
  }
  return resolveServeBindValue(raw)
}

function resolveServeServiceBrowserSidecar(
  explicit: OrcadBrowserSidecarMode | null | undefined,
  env: NodeJS.ProcessEnv
): OrcadBrowserSidecarMode | null {
  if (explicit) {
    return explicit
  }
  const rawEnv = env[ORCA_BROWSER_SIDECAR_ENV]
  if (rawEnv === undefined || rawEnv.trim().length === 0) {
    return null
  }
  try {
    return parseOrcadBrowserSidecarMode(rawEnv, ORCA_BROWSER_SIDECAR_ENV)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : `Invalid ${ORCA_BROWSER_SIDECAR_ENV} value.`
    )
  }
}

/** Build the platform service unit after validating all serve network options. */
async function serviceSpec(
  deps: ServeServiceDeps,
  options: {
    command: string
    port?: string | null
    bind?: string | null
    pairingAddress?: string | null
    allowPublic?: boolean
    refusePublic?: boolean
    browserSidecar?: OrcadBrowserSidecarMode | null
  }
): Promise<ServeServiceSpec> {
  const systemdUnitDir =
    deps.platform === 'linux'
      ? await resolveSystemdServeUnitDirectory(deps.homeDir, deps.env.XDG_RUNTIME_DIR, deps.run)
      : ''
  return renderServeService({
    platform: deps.platform,
    homeDir: deps.homeDir,
    systemdUnitDir,
    command: options.command,
    userDataPath: resolveLaunchUserDataPath(deps.env),
    defaultUserDataPath: getPlatformUserDataPath(deps.platform, deps.homeDir),
    path: resolveServicePath(deps.env),
    port: options.port,
    bind: resolveServeServiceBind(options.bind),
    pairingAddress: options.pairingAddress,
    allowPublic: options.allowPublic,
    refusePublic: options.refusePublic,
    browserSidecar: options.browserSidecar
  })
}

async function lingerState(deps: ServeServiceDeps): Promise<'yes' | 'no' | 'unknown'> {
  const result = await deps.run('loginctl', [
    'show-user',
    String(deps.uid),
    '--property=Linger',
    '--value'
  ])
  const value = result.out.trim()
  return result.code === 0 && (value === 'yes' || value === 'no') ? value : 'unknown'
}

async function mustRun(deps: ServeServiceDeps, program: string, args: string[]): Promise<void> {
  const result = await deps.run(program, args)
  if (result.code !== 0) {
    throw new RuntimeClientError(
      'service_manager_failed',
      `\`${[program, ...args].join(' ')}\` failed: ${result.out.trim() || `exit ${String(result.code)}`}`
    )
  }
}

/** Render and optionally install the supervised serve service for the current platform. */
export async function installServeService(
  options: {
    command: string | null
    port?: string | null
    bind?: string | null
    pairingAddress?: string | null
    allowPublic?: boolean
    refusePublic?: boolean
    browserSidecar?: OrcadBrowserSidecarMode | null
    force?: boolean
    dryRun: boolean
  },
  deps: ServeServiceDeps = defaultDeps()
): Promise<Record<string, unknown>> {
  requireManager(deps.platform)
  const userDataPath = resolveLaunchUserDataPath(deps.env)
  const servicePath = resolveServicePath(deps.env)
  const spec = await serviceSpec(deps, {
    ...options,
    browserSidecar: resolveServeServiceBrowserSidecar(options.browserSidecar, deps.env),
    command: resolveServiceCommand(options.command, deps)
  })
  if (options.dryRun) {
    return { installed: false, dryRun: true, ...spec }
  }
  if (spec.manager === 'systemd') {
    const existing = readExistingSystemdUnit(spec.unitPath)
    if (existing.kind === 'directory') {
      throw new RuntimeClientError(
        'service_unit_customized',
        `Refusing to overwrite directory at ${spec.unitPath}.`
      )
    }
    if (!options.force && existing.kind !== 'absent') {
      if (existing.kind === 'nonregular') {
        throw new RuntimeClientError(
          'service_unit_customized',
          `Refusing to overwrite non-regular systemd unit path at ${spec.unitPath}. Replace it manually or re-run with --force to replace the unit entry itself.`
        )
      }
      if (
        existing.kind === 'too-large' ||
        !isStockOrcaSystemdUnit(existing.content, { userDataPath, path: servicePath })
      ) {
        throw new RuntimeClientError(
          'service_unit_customized',
          `Refusing to overwrite customized or unmanaged systemd unit at ${spec.unitPath}. Move customizations into ${spec.unitPath}.d/override.conf so reinstalls keep them, or re-run with --force to replace it.`
        )
      }
    }
    writeSystemdUnitSafely(spec.unitPath, spec.content, existing, options.force === true)
  } else {
    mkdirSync(dirname(spec.unitPath), { recursive: true })
    writeFileSync(spec.unitPath, spec.content, { mode: 0o644 })
  }
  if (spec.logPath) {
    mkdirSync(dirname(spec.logPath), { recursive: true, mode: 0o700 })
  }
  // Reinstalling retries a supervisor stopped by the crash-loop brake.
  clearServeSupervisorBrake(userDataPath)
  if (spec.manager === 'launchd') {
    await deps.run('launchctl', ['bootout', `gui/${deps.uid}/${spec.name}`])
    await mustRun(deps, 'launchctl', ['bootstrap', `gui/${deps.uid}`, spec.unitPath])
    return {
      installed: true,
      manager: spec.manager,
      name: spec.name,
      unitPath: spec.unitPath,
      logPath: spec.logPath
    }
  }
  await mustRun(deps, 'systemctl', ['--user', 'daemon-reload'])
  await mustRun(deps, 'systemctl', ['--user', 'enable', spec.name])
  await mustRun(deps, 'systemctl', ['--user', 'restart', spec.name])
  return {
    installed: true,
    manager: spec.manager,
    name: spec.name,
    unitPath: spec.unitPath,
    linger: await lingerState(deps)
  }
}

export type ServeServiceStatus = {
  installed: boolean
  manager: ServeServiceSpec['manager']
  name: string
  unitPath: string
  /** Execution-boundary verdict for the supervisor: never guessed when the manager cannot answer. */
  verdict: 'live' | 'exited' | 'unverifiable'
  pid: number | null
  detail: string
  gaveUp: string | null
}

export async function readServeServiceStatus(
  deps: ServeServiceDeps = defaultDeps()
): Promise<ServeServiceStatus> {
  requireManager(deps.platform)
  const spec = await serviceSpec(deps, { command: 'orca' })
  const base = {
    installed: existsSync(spec.unitPath),
    manager: spec.manager,
    name: spec.name,
    unitPath: spec.unitPath,
    gaveUp: readServeSupervisorBrake(resolveLaunchUserDataPath(deps.env))?.gaveUp?.reason ?? null
  }
  if (spec.manager === 'launchd') {
    const result = await deps.run('launchctl', ['print', `gui/${deps.uid}/${spec.name}`])
    if (result.code === null) {
      return { ...base, verdict: 'unverifiable', pid: null, detail: 'launchctl did not answer' }
    }
    // Other launchctl failures cannot establish an exit, e.g. a missing GUI session over SSH.
    if (result.code === 113) {
      return { ...base, verdict: 'exited', pid: null, detail: 'not loaded' }
    }
    if (result.code !== 0) {
      return {
        ...base,
        verdict: 'unverifiable',
        pid: null,
        detail: result.out.trim() || 'launchctl failed'
      }
    }
    const pid = Number(/^\s*pid = (\d+)/m.exec(result.out)?.[1] ?? 0) || null
    const state = /^\s*state = (\S+)/m.exec(result.out)?.[1] ?? 'unknown'
    return { ...base, verdict: pid ? 'live' : 'exited', pid, detail: state }
  }
  const result = await deps.run('systemctl', [
    '--user',
    'show',
    spec.name,
    '--property=ActiveState,SubState,MainPID'
  ])
  if (result.code !== 0) {
    return {
      ...base,
      verdict: 'unverifiable',
      pid: null,
      detail: 'systemctl --user did not answer'
    }
  }
  const lines = result.out.split('\n')
  const field = (key: string): string => {
    const prefix = `${key}=`
    for (const line of lines) {
      if (line.startsWith(prefix)) {
        return line.slice(prefix.length)
      }
    }
    return ''
  }
  const pid = Number(field('MainPID')) || null
  const active = field('ActiveState')
  return {
    ...base,
    verdict: active === 'active' && pid ? 'live' : 'exited',
    pid,
    detail: `${active || 'unknown'} (${field('SubState') || 'unknown'})`
  }
}

export async function uninstallServeService(
  deps: ServeServiceDeps = defaultDeps()
): Promise<Record<string, unknown>> {
  requireManager(deps.platform)
  const spec = await serviceSpec(deps, { command: 'orca' })
  const existed = await removeServeServiceUnit(spec, deps.run, deps.uid)
  return { removed: existed, manager: spec.manager, name: spec.name, unitPath: spec.unitPath }
}

function emit<T>(result: T, json: boolean, format: (value: T) => string): void {
  console.log(json ? JSON.stringify({ ok: true, result }, null, 2) : format(result))
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export const SERVE_SERVICE_HANDLERS: Record<string, CommandHandler> = {
  'serve service install': async ({ flags, json }) => {
    if (flags.get('allow-public') === true && flags.get('refuse-public') === true) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Use either --allow-public or --refuse-public, not both.'
      )
    }
    const options = {
      command: optionalString(flags.get('command')),
      // Validate before launchd can loop on a bad value and trip the supervisor brake.
      port: getOptionalServePort(flags),
      bind: getOptionalServeBind(flags),
      pairingAddress: optionalString(flags.get('pairing-address')),
      allowPublic: flags.get('allow-public') === true,
      refusePublic: flags.get('refuse-public') === true,
      browserSidecar: getOptionalServeBrowserSidecar(flags, process.env, { includeEnv: true }),
      force: flags.get('force') === true,
      dryRun: flags.has('dry-run')
    }
    reenterPackagedElectron()
    const result = await installServeService(options)
    emit(result, json, formatServeServiceInstall)
  },
  'serve service status': async ({ json }) => {
    const result = await readServeServiceStatus()
    emit(result, json, formatServeServiceStatus)
  },
  'serve service uninstall': async ({ json }) => {
    const result = await uninstallServeService()
    emit(result, json, (value) =>
      value.removed ? `Removed ${String(value.name)}.` : `${String(value.name)} was not installed.`
    )
  }
}
