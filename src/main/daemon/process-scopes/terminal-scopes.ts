/** Keep terminal cgroups beside the daemon to isolate resource-limit failures; bind their slice to its lifetime. */
import { accessSync, constants, existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { runProcessSync } from '@orca/process-host'
import { userManagerEnv } from './daemon-cgroup-scope'
import {
  defaultTerminalScopeAsyncRunner,
  ensureBoundTerminalSlice as ensureBoundTerminalSliceWithRunner,
  ensureBoundTerminalSliceAsync,
  type EnsureBoundTerminalSliceResult,
  type TerminalScopeAsyncRunner,
  type TerminalScopeRunner
} from './terminal-slice-binding'

// Bound synchronous user-manager calls within the launcher's pre-readiness startup wait.
const defaultTerminalScopeRunner: TerminalScopeRunner = (program, args, env) =>
  runProcessSync({ program, args, env, timeoutMs: 1_500 })

export function ensureBoundTerminalSlice(
  slice: string,
  boundScope: string,
  managerEnv: NodeJS.ProcessEnv,
  run: TerminalScopeRunner = defaultTerminalScopeRunner
): EnsureBoundTerminalSliceResult {
  return ensureBoundTerminalSliceWithRunner(slice, boundScope, managerEnv, run)
}

export { ensureBoundTerminalSliceAsync, type TerminalScopeAsyncRunner }
import {
  enforcedTerminalMemoryLimits,
  requestedTerminalMemoryLimits,
  TERMINAL_MEMORY_LIMIT_FILES,
  terminalMemoryLimitsReport,
  type TerminalMemoryLimitsReport
} from './terminal-memory-limits'
import type {
  PtyProcessCeilingOffReason,
  PtyProcessCeilingState
} from '#shared/terminal/pty/native-process/pty-process-ceiling-state'

/** Keeps the rest of a scope running after the kernel OOM-kills one process; older systemd rejects it. */
export const OOM_CONTINUE_PROPERTY = 'OOMPolicy=continue'
const STOP_TIMEOUT_PROPERTY = 'TimeoutStopSec=5s'
export const PROVIDER_SCOPE_ARGS = [
  `--property=${OOM_CONTINUE_PROPERTY}`,
  `--property=${STOP_TIMEOUT_PROPERTY}`
]
const PTY_PROCESS_CEILING_ENV = 'ORCA_TERMINAL_PROCESS_CEILING'
/** Reserve tasks for shell hooks and a build step before accepting an opt-in ceiling. */
const MIN_CEILING = 64
const MAX_CEILING = 0xffff_ffff
const CGROUP_ROOT = '/sys/fs/cgroup'
/** Search here first: a shadowing `env` on PATH (uv installs one) exits before it can exec the shell (#56972). */
const SYSTEM_BIN_DIRS = ['/usr/bin', '/bin']
const PROBE_SCRIPT =
  'read -r line < /proc/self/cgroup; echo "$line"; d="/sys/fs/cgroup${line#0::}"; ' +
  `for f in pids.max ${TERMINAL_MEMORY_LIMIT_FILES.join(' ')}; do ` +
  '[ -r "$d/$f" ] && IFS= read -r value < "$d/$f" && printf "%s=%s\\n" "$f" "$value"; done; :'

export type TerminalScopeRuntime = {
  slice: string
  sliceCgroupPath: string
  systemdRun: string
  envBinary: string
  managerEnv: NodeJS.ProcessEnv
  /** True when systemd-run accepts `--expand-environment=no` (systemd >= 254). */
  noExpandEnvironment: boolean
  /** The daemon scope's name, sanitized; shared by the slice and every scope name. */
  launchId: string
  /** `--property=` values every terminal scope gets; each one was accepted by the probe. */
  properties: string[]
}

type TerminalScopeResolution = {
  ceiling: PtyProcessCeilingState
  /** Log why scopes are off; timedOut distinguishes a slow manager from an explicit refusal. */
  scopes: { on: TerminalScopeRuntime } | { off: PtyProcessCeilingOffReason; timedOut?: true }
  /** Present only for requested limits. Daemon provider scopes reuse the verified assignments. */
  memory?: TerminalMemoryLimitsReport
}

function parsePtyProcessCeiling(
  raw: string | undefined
): { kind: 'off' } | { kind: 'limit'; limit: number } | { kind: 'invalid' } {
  if (raw === undefined || raw.trim() === '' || raw.trim() === '0') {
    return { kind: 'off' }
  }
  const limit = Number(raw.trim())
  return Number.isSafeInteger(limit) && limit >= MIN_CEILING && limit <= MAX_CEILING
    ? { kind: 'limit', limit }
    : { kind: 'invalid' }
}

export const sanitizeTerminalScopeId = (id: string): string => id.replace(/[^A-Za-z0-9]/g, '_')

/** The daemon scope's name, sanitized; the slice and every scope name derive from it. */
export const terminalLaunchId = (daemonScope: string): string =>
  sanitizeTerminalScopeId(basename(daemonScope, '.scope'))

/** No dashes: systemd reads `a-b.slice` as a child of `a.slice`, and this one must be top-level. */
export function terminalSliceName(launchId: string): string {
  return `orca_ptys_${launchId}.slice`
}

function findSystemFirstExecutable(name: string, path: string | undefined): string | null {
  for (const dir of [...SYSTEM_BIN_DIRS, ...(path ?? '').split(delimiter)].filter(isAbsolute)) {
    try {
      accessSync(join(dir, name), constants.X_OK)
      return join(dir, name)
    } catch {}
  }
  return null
}

/** Async sibling for main-process callers that must not block the event loop. */
export async function findSystemFirstExecutableAsync(
  name: string,
  path: string | undefined
): Promise<string | null> {
  for (const dir of [...SYSTEM_BIN_DIRS, ...(path ?? '').split(delimiter)].filter(isAbsolute)) {
    try {
      await access(join(dir, name), constants.X_OK)
      return join(dir, name)
    } catch {}
  }
  return null
}

/**
 * systemd 258+ enables `$VAR`/`${VAR}` expansion in `--scope` argv by default, which corrupts
 * provider prompts and shell arguments; systemd < 254 rejects `--expand-environment=no`.
 */
function probeNoExpandEnvironment(
  systemdRun: string,
  run: TerminalScopeRunner = defaultTerminalScopeRunner,
  env: NodeJS.ProcessEnv = process.env
): { supported: boolean | null; timedOut: boolean } {
  try {
    const res = run(systemdRun, ['--help'], env)
    if (res.timedOut) {
      return { supported: null, timedOut: true }
    }
    if (res.code !== 0) {
      return { supported: null, timedOut: false }
    }
    return {
      supported: res.stdout.includes('--expand-environment='),
      timedOut: false
    }
  } catch {
    return { supported: null, timedOut: false }
  }
}

/** Async sibling for Electron main app-side provider scope initialization. */
export async function probeNoExpandEnvironmentAsync(
  systemdRun: string,
  run: TerminalScopeAsyncRunner = defaultTerminalScopeAsyncRunner,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ supported: boolean | null; timedOut: boolean }> {
  try {
    const res = await run(systemdRun, ['--help'], env)
    if (res.timedOut) {
      return { supported: null, timedOut: true }
    }
    if (res.code !== 0) {
      return { supported: null, timedOut: false }
    }
    return {
      supported: res.stdout.includes('--expand-environment='),
      timedOut: false
    }
  } catch {
    return { supported: null, timedOut: false }
  }
}

type ResolveInput = {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  /** From `ownFreshDaemonScope`: the daemon's own scope, only when its launcher created it. */
  daemonScope: string | null
  run?: TerminalScopeRunner
  findExecutable?: (name: string) => string | null
  unifiedCgroup?: () => boolean
  setWindowsLimit?: (limit: number) => boolean
}

type ScopePropertiesProbe =
  | { ok: false; timedOut: boolean }
  | { ok: true; sliceControlGroup: string; cgroupValues: Record<string, string> }

/** Starts one throwaway scope with these properties and reads back what the kernel made of them. */
function probeScopeProperties(
  properties: readonly string[],
  {
    systemdRun,
    slice,
    noExpandEnvironment,
    run,
    managerEnv
  }: {
    systemdRun: string
    slice: string
    noExpandEnvironment: boolean
    run: TerminalScopeRunner
    managerEnv: NodeJS.ProcessEnv
  }
): ScopePropertiesProbe {
  const probe = run(
    systemdRun,
    [
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      ...(noExpandEnvironment ? ['--expand-environment=no'] : []),
      `--slice=${slice}`,
      ...properties.map((property) => `--property=${property}`),
      '--',
      '/bin/sh',
      '-c',
      PROBE_SCRIPT
    ],
    managerEnv
  )
  const [cgroupLine, ...limitLines] = probe.stdout.trim().split('\n')
  if (probe.code !== 0 || probe.timedOut || !cgroupLine?.startsWith('0::/')) {
    return { ok: false, timedOut: probe.timedOut }
  }
  const cgroupValues = Object.fromEntries(
    limitLines.map((line) => {
      const at = line.indexOf('=')
      return [line.slice(0, at), line.slice(at + 1).trim()]
    })
  )
  return { ok: true, sliceControlGroup: dirname(cgroupLine.slice('0::'.length)), cgroupValues }
}

/** Enable scopes only after a successful property probe; report limits only when kernel files confirm them. */
export function resolveTerminalScopes(input: ResolveInput): TerminalScopeResolution {
  const parsed = parsePtyProcessCeiling(input.env[PTY_PROCESS_CEILING_ENV])
  const limit = parsed.kind === 'limit' ? parsed.limit : null
  const memoryRequest = requestedTerminalMemoryLimits(input.env)
  const memoryRequested = memoryRequest.properties.length + memoryRequest.invalid.length > 0
  const withMemory = (
    resolution: TerminalScopeResolution,
    applied: string[] = []
  ): TerminalScopeResolution =>
    memoryRequested
      ? { ...resolution, memory: terminalMemoryLimitsReport(memoryRequest, applied) }
      : resolution
  const ceilingOff = (reason: PtyProcessCeilingOffReason): PtyProcessCeilingState => ({
    state: 'off',
    reason:
      parsed.kind === 'off' ? 'disabled' : parsed.kind === 'invalid' ? 'invalid_limit' : reason
  })
  const off = (reason: PtyProcessCeilingOffReason, timedOut = false): TerminalScopeResolution =>
    withMemory({
      ceiling: ceilingOff(reason),
      scopes: timedOut ? { off: reason, timedOut } : { off: reason }
    })
  if (input.platform === 'win32') {
    // Per-terminal memory limits are implemented only for Linux scopes.
    return withMemory({
      ceiling:
        limit !== null && input.setWindowsLimit?.(limit)
          ? { state: 'on', limit, mechanism: 'windows-job', unit: null }
          : ceilingOff('native_unavailable'),
      scopes: { off: 'unsupported_platform' }
    })
  }
  if (input.platform !== 'linux') {
    return off('unsupported_platform')
  }
  // Bind only to a fresh daemon-only scope; legacy scopes may include the GUI, and enforcement requires cgroups v2.
  const unifiedCgroup =
    input.unifiedCgroup ?? (() => existsSync(join(CGROUP_ROOT, 'cgroup.controllers')))
  if (!input.daemonScope || !unifiedCgroup()) {
    return off('no_user_manager')
  }
  const find =
    input.findExecutable ?? ((name: string) => findSystemFirstExecutable(name, input.env.PATH))
  const systemdRun = find('systemd-run')
  // env restores the shell’s session variables after contacting the verified manager.
  const envBinary = find('env')
  if (!systemdRun || !envBinary) {
    // One reason for either wrapper keeps the reported enum closed for older readers.
    return off('systemd_run_missing')
  }
  const run = input.run ?? defaultTerminalScopeRunner
  const managerEnv = userManagerEnv(input.env)
  const launchId = terminalLaunchId(input.daemonScope)
  const slice = terminalSliceName(launchId)
  const expandProbe = probeNoExpandEnvironment(systemdRun, run, managerEnv)
  if (expandProbe.supported === null) {
    return off('slice_unavailable', expandProbe.timedOut)
  }
  const noExpandEnvironment = expandProbe.supported
  try {
    const sliceResult = ensureBoundTerminalSlice(slice, input.daemonScope, managerEnv, run)
    if (!sliceResult.ok) {
      return off('slice_unavailable', sliceResult.timedOut)
    }
    let probeTimedOut = false
    // Probe properties directly: unsupported scope properties fail the entire terminal launch.
    const base = [STOP_TIMEOUT_PROPERTY, ...(limit !== null ? [`TasksMax=${limit}`] : [])]
    const tiers = [[OOM_CONTINUE_PROPERTY, ...base], base]
    // Retry without memory properties so their rejection does not disable terminal isolation.
    const candidates =
      memoryRequest.properties.length > 0
        ? [...tiers.map((tier) => [...tier, ...memoryRequest.properties]), ...tiers]
        : tiers
    for (const properties of candidates) {
      const probe = probeScopeProperties(properties, {
        systemdRun,
        slice,
        noExpandEnvironment,
        run,
        managerEnv
      })
      if (!probe.ok) {
        probeTimedOut ||= probe.timedOut
        // Stop retries after a timeout to preserve the launcher’s startup budget.
        if (probe.timedOut) {
          break
        }
        continue
      }
      const { sliceControlGroup, cgroupValues } = probe
      // TasksMax can be accepted without pids delegation; check actual kernel enforcement.
      const enforced = limit !== null && cgroupValues['pids.max'] === String(limit)
      const memoryApplied = enforcedTerminalMemoryLimits(properties, cgroupValues)
      return withMemory(
        {
          ceiling: enforced
            ? {
                state: 'on',
                limit,
                mechanism: 'systemd-slice',
                unit: slice,
                controlGroup: sliceControlGroup
              }
            : ceilingOff('controller_unavailable'),
          scopes: {
            on: {
              slice,
              sliceCgroupPath: join(CGROUP_ROOT, sliceControlGroup),
              systemdRun,
              envBinary,
              managerEnv,
              noExpandEnvironment,
              launchId,
              properties: properties.filter((property) =>
                property.startsWith('TasksMax=')
                  ? enforced
                  : !memoryRequest.properties.includes(property) || memoryApplied.includes(property)
              )
            }
          }
        },
        memoryApplied
      )
    }
    if (sliceResult.created) {
      run('systemctl', ['--user', '--no-block', 'stop', slice], managerEnv)
    }
    return off('slice_unavailable', probeTimedOut)
  } catch {
    return off('slice_unavailable')
  }
}
