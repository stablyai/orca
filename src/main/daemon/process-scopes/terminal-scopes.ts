/** Keep terminal cgroups beside the daemon to isolate resource-limit failures; bind their slice to its lifetime. */
import { accessSync, constants, existsSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { runProcessSync } from '@orca/process-host'
import { userManagerEnv } from './daemon-cgroup-scope'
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
} from '../../../shared/terminal/pty/native-process/pty-process-ceiling-state'

export const PTY_PROCESS_CEILING_ENV = 'ORCA_TERMINAL_PROCESS_CEILING'
/** Reserve tasks for shell hooks and a build step before accepting an opt-in ceiling. */
const MIN_CEILING = 64
const MAX_CEILING = 0xffff_ffff
export const CGROUP_ROOT = '/sys/fs/cgroup'
/** Search here first: a shadowing `env` on PATH (uv installs one) exits before it can exec the shell (#56972). */
export const SYSTEM_BIN_DIRS = ['/usr/bin', '/bin']
const PROBE_SCRIPT =
  'read -r line < /proc/self/cgroup; echo "$line"; d="/sys/fs/cgroup${line#0::}"; ' +
  `for f in pids.max ${TERMINAL_MEMORY_LIMIT_FILES.join(' ')}; do ` +
  '[ -r "$d/$f" ] && printf "%s=%s\\n" "$f" "$(cat "$d/$f")"; done; :'

export type ScopeCommandResult = { code: number | null; timedOut: boolean; stdout: string }

type Runner = (program: string, args: string[], env: NodeJS.ProcessEnv) => ScopeCommandResult

// Bound synchronous user-manager calls within the launcher’s startup wait.
const defaultRunner: Runner = (program, args, env) =>
  runProcessSync({ program, args, env, timeoutMs: 1_500 })

export type TerminalScopeRuntime = {
  slice: string
  sliceCgroupPath: string
  systemdRun: string
  envBinary: string
  /** The daemon scope's name, sanitized; shared by the slice and every scope name. */
  launchId: string
  /** `--property=` values every terminal scope gets; each one was accepted by the probe. */
  properties: string[]
}

export type TerminalScopeResolution = {
  ceiling: PtyProcessCeilingState
  /** Log why scopes are off; timedOut distinguishes a slow manager from an explicit refusal. */
  scopes: { on: TerminalScopeRuntime } | { off: PtyProcessCeilingOffReason; timedOut?: true }
  /** Present only when a memory limit was requested; log-only. */
  memory?: TerminalMemoryLimitsReport
}

export function parsePtyProcessCeiling(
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

const sanitizeId = (id: string): string => id.replace(/[^A-Za-z0-9]/g, '_')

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

export type ResolveTerminalScopesBaseInput = {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  /** From `ownFreshDaemonScope`: the daemon's own scope, only when its launcher created it. */
  daemonScope: string | null
  findExecutable?: (name: string) => string | null
  unifiedCgroup?: () => boolean
  setWindowsLimit?: (limit: number) => boolean
}

type ResolveInput = ResolveTerminalScopesBaseInput & {
  run?: Runner
}

export type TerminalScopeProbePlan = {
  slice: string
  systemdRun: string
  envBinary: string
  launchId: string
  managerEnv: NodeJS.ProcessEnv
  sliceArgs: string[]
  candidates: string[][]
  off: (reason: PtyProcessCeilingOffReason, timedOut?: boolean) => TerminalScopeResolution
  probeArgs: (properties: string[]) => string[]
  parseProbe: (properties: string[], probe: ScopeCommandResult) => TerminalScopeResolution | null
}

export type TerminalScopePrecheck = {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  daemonScope: string | null
  unifiedCgroup: boolean
  systemdRun: string | null
  envBinary: string | null
  managerEnv: NodeJS.ProcessEnv
  setWindowsLimit?: (limit: number) => boolean
}

export function buildTerminalScopeProbePlan(
  input: TerminalScopePrecheck
):
  | { kind: 'resolved'; resolution: TerminalScopeResolution }
  | { kind: 'probe'; plan: TerminalScopeProbePlan } {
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
    return {
      kind: 'resolved',
      resolution: withMemory({
        ceiling:
          limit !== null && input.setWindowsLimit?.(limit)
            ? { state: 'on', limit, mechanism: 'windows-job', unit: null }
            : ceilingOff('native_unavailable'),
        scopes: { off: 'unsupported_platform' }
      })
    }
  }
  if (input.platform !== 'linux') {
    return { kind: 'resolved', resolution: off('unsupported_platform') }
  }
  // Bind only to a fresh daemon-only scope; legacy scopes may include the GUI, and enforcement requires cgroups v2.
  if (!input.daemonScope || !input.unifiedCgroup) {
    return { kind: 'resolved', resolution: off('no_user_manager') }
  }
  const { systemdRun, envBinary, managerEnv } = input
  if (!systemdRun || !envBinary) {
    // One reason for either wrapper keeps the reported enum closed for older readers.
    return { kind: 'resolved', resolution: off('systemd_run_missing') }
  }
  const launchId = sanitizeId(basename(input.daemonScope, '.scope'))
  const slice = terminalSliceName(launchId)
  // Probe properties directly: unsupported scope properties fail the entire terminal launch.
  const base = ['TimeoutStopSec=5s', ...(limit !== null ? [`TasksMax=${limit}`] : [])]
  const tiers = [['OOMPolicy=continue', ...base], base]
  // Retry without memory properties so their rejection does not disable terminal isolation.
  const candidates =
    memoryRequest.properties.length > 0
      ? [...tiers.map((tier) => [...tier, ...memoryRequest.properties]), ...tiers]
      : tiers
  return {
    kind: 'probe',
    plan: {
      slice,
      systemdRun,
      envBinary,
      launchId,
      managerEnv,
      sliceArgs: [
        '--user',
        'call',
        'org.freedesktop.systemd1',
        '/org/freedesktop/systemd1',
        'org.freedesktop.systemd1.Manager',
        'StartTransientUnit',
        'ssa(sv)a(sa(sv))',
        slice,
        'fail',
        '2',
        'BindsTo',
        'as',
        '1',
        input.daemonScope,
        'After',
        'as',
        '1',
        input.daemonScope,
        '0'
      ],
      candidates,
      off,
      probeArgs: (properties) => [
        '--user',
        '--scope',
        '--quiet',
        '--collect',
        `--slice=${slice}`,
        ...properties.map((property) => `--property=${property}`),
        '--',
        '/bin/sh',
        '-c',
        PROBE_SCRIPT
      ],
      parseProbe: (properties, probe) => {
        const [cgroupLine, ...limitLines] = probe.stdout.trim().split('\n')
        if (probe.code !== 0 || probe.timedOut || !cgroupLine?.startsWith('0::/')) {
          return null
        }
        const cgroupValues = Object.fromEntries(
          limitLines.map((line) => {
            const at = line.indexOf('=')
            return [line.slice(0, at), line.slice(at + 1).trim()]
          })
        )
        const sliceControlGroup = dirname(cgroupLine.slice('0::'.length))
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
                launchId,
                properties: properties.filter((property) =>
                  property.startsWith('TasksMax=')
                    ? enforced
                    : !memoryRequest.properties.includes(property) ||
                      memoryApplied.includes(property)
                )
              }
            }
          },
          memoryApplied
        )
      }
    }
  }
}

/** Enable scopes only after a successful property probe; report limits only when kernel files confirm them. */
export function resolveTerminalScopes(input: ResolveInput): TerminalScopeResolution {
  const isLinuxScoped =
    input.platform === 'linux' &&
    Boolean(input.daemonScope) &&
    (input.unifiedCgroup ?? (() => existsSync(join(CGROUP_ROOT, 'cgroup.controllers'))))()
  const find =
    input.findExecutable ?? ((name: string) => findSystemFirstExecutable(name, input.env.PATH))
  const prepared = buildTerminalScopeProbePlan({
    env: input.env,
    platform: input.platform,
    daemonScope: input.daemonScope,
    unifiedCgroup: isLinuxScoped,
    systemdRun: isLinuxScoped ? find('systemd-run') : null,
    envBinary: isLinuxScoped ? find('env') : null,
    managerEnv: isLinuxScoped ? userManagerEnv(input.env) : input.env,
    setWindowsLimit: input.setWindowsLimit
  })
  if (prepared.kind === 'resolved') {
    return prepared.resolution
  }
  const { plan } = prepared
  const run = input.run ?? defaultRunner
  try {
    const created = run('busctl', plan.sliceArgs, plan.managerEnv)
    if (created.code !== 0 || created.timedOut) {
      return plan.off('slice_unavailable', created.timedOut)
    }
    let probeTimedOut = false
    for (const properties of plan.candidates) {
      const probe = run(plan.systemdRun, plan.probeArgs(properties), plan.managerEnv)
      const resolved = plan.parseProbe(properties, probe)
      if (resolved) {
        return resolved
      }
      probeTimedOut ||= probe.timedOut
      // Stop retries after a timeout to preserve the launcher’s startup budget.
      if (probe.timedOut) {
        break
      }
    }
    run('systemctl', ['--user', '--no-block', 'stop', plan.slice], plan.managerEnv)
    return plan.off('slice_unavailable', probeTimedOut)
  } catch {
    return plan.off('slice_unavailable')
  }
}
