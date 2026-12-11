import { access, constants } from 'node:fs/promises'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { userManagerEnvAsync } from './daemon-cgroup-scope-async'
import {
  enforcedTerminalMemoryLimits,
  requestedTerminalMemoryLimits,
  TERMINAL_MEMORY_LIMIT_FILES,
  terminalMemoryLimitsReport
} from './terminal-memory-limits'
import {
  parsePtyProcessCeiling,
  PTY_PROCESS_CEILING_ENV,
  terminalSliceName,
  type TerminalScopeResolution
} from './terminal-scopes'
import type {
  PtyProcessCeilingOffReason,
  PtyProcessCeilingState
} from '../../../shared/terminal/pty/native-process/pty-process-ceiling-state'

const CGROUP_ROOT = '/sys/fs/cgroup'
const SYSTEM_BIN_DIRS = ['/usr/bin', '/bin']
const PROBE_SCRIPT =
  'read -r line < /proc/self/cgroup; echo "$line"; d="/sys/fs/cgroup${line#0::}"; ' +
  `for f in pids.max ${TERMINAL_MEMORY_LIMIT_FILES.join(' ')}; do ` +
  '[ -r "$d/$f" ] && printf "%s=%s\\n" "$f" "$(cat "$d/$f")"; done; :'

const sanitizeId = (id: string): string => id.replace(/[^A-Za-z0-9]/g, '_')

async function findSystemFirstExecutableAsync(
  name: string,
  path: string | undefined
): Promise<string | null> {
  for (const dir of [...SYSTEM_BIN_DIRS, ...(path ?? '').split(delimiter)].filter(isAbsolute)) {
    const candidate = join(dir, name)
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {}
  }
  return null
}

/** Async counterpart so daemon startup overlaps systemd scope probes with other startup I/O. */
export async function resolveTerminalScopesAsync(input: {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  daemonScope: string | null
  setWindowsLimit?: (limit: number) => boolean
}): Promise<TerminalScopeResolution> {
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
  const hasUnifiedCgroup = await access(join(CGROUP_ROOT, 'cgroup.controllers'))
    .then(() => true)
    .catch(() => false)
  if (!input.daemonScope || !hasUnifiedCgroup) {
    return off('no_user_manager')
  }
  const [systemdRun, envBinary] = await Promise.all([
    findSystemFirstExecutableAsync('systemd-run', input.env.PATH),
    findSystemFirstExecutableAsync('env', input.env.PATH)
  ])
  if (!systemdRun || !envBinary) {
    return off('systemd_run_missing')
  }
  const managerEnv = await userManagerEnvAsync(input.env)
  const launchId = sanitizeId(basename(input.daemonScope, '.scope'))
  const slice = terminalSliceName(launchId)
  try {
    const created = await runProcess({
      program: 'busctl',
      args: [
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
      env: managerEnv,
      timeoutMs: 1_500
    })
    if (created.code !== 0 || created.timedOut) {
      return off('slice_unavailable', created.timedOut)
    }
    let probeTimedOut = false
    const base = ['TimeoutStopSec=5s', ...(limit !== null ? [`TasksMax=${limit}`] : [])]
    const tiers = [['OOMPolicy=continue', ...base], base]
    const candidates =
      memoryRequest.properties.length > 0
        ? [...tiers.map((tier) => [...tier, ...memoryRequest.properties]), ...tiers]
        : tiers
    for (const properties of candidates) {
      const probe = await runProcess({
        program: systemdRun,
        args: [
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
        env: managerEnv,
        timeoutMs: 1_500
      })
      const [cgroupLine, ...limitLines] = probe.stdout.trim().split('\n')
      if (probe.code !== 0 || probe.timedOut || !cgroupLine?.startsWith('0::/')) {
        probeTimedOut ||= probe.timedOut
        if (probe.timedOut) {
          break
        }
        continue
      }
      const cgroupValues = Object.fromEntries(
        limitLines.map((line) => {
          const at = line.indexOf('=')
          return [line.slice(0, at), line.slice(at + 1).trim()]
        })
      )
      const sliceControlGroup = dirname(cgroupLine.slice('0::'.length))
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
                  : !memoryRequest.properties.includes(property) || memoryApplied.includes(property)
              )
            }
          }
        },
        memoryApplied
      )
    }
    await runProcess({
      program: 'systemctl',
      args: ['--user', '--no-block', 'stop', slice],
      env: managerEnv,
      timeoutMs: 1_500
    })
    return off('slice_unavailable', probeTimedOut)
  } catch {
    return off('slice_unavailable')
  }
}
