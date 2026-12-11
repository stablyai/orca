import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { userManagerEnv } from './daemon-cgroup-scope'
import {
  enforcedTerminalMemoryLimits,
  requestedTerminalMemoryLimits,
  terminalMemoryLimitsReport
} from './terminal-memory-limits'
import {
  CGROUP_ROOT,
  findSystemFirstExecutable,
  parsePtyProcessCeiling,
  PROBE_SCRIPT,
  PTY_PROCESS_CEILING_ENV,
  resolveTerminalScopes,
  sanitizeTerminalScopeId,
  terminalSliceName,
  type TerminalScopeResolution
} from './terminal-scopes'
import type {
  PtyProcessCeilingOffReason,
  PtyProcessCeilingState
} from '../../../shared/terminal/pty/native-process/pty-process-ceiling-state'

type AsyncRunner = (
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv
) => Promise<{ code: number | null; timedOut: boolean; stdout: string }>

const defaultAsyncRunner: AsyncRunner = (program, args, env) =>
  runProcess({ program, args, env, timeoutMs: 1_500 })

/** Async variant of resolveTerminalScopes so Linux systemd D-Bus probes do not block daemon socket bind. */
export async function resolveTerminalScopesAsync(input: {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  daemonScope: string | null
  run?: AsyncRunner
  findExecutable?: (name: string) => string | null
  unifiedCgroup?: () => boolean
  setWindowsLimit?: (limit: number) => boolean
}): Promise<TerminalScopeResolution> {
  if (input.platform !== 'linux') {
    return resolveTerminalScopes({
      env: input.env,
      platform: input.platform,
      daemonScope: input.daemonScope,
      setWindowsLimit: input.setWindowsLimit
    })
  }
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
  const unifiedCgroup =
    input.unifiedCgroup ?? (() => existsSync(join(CGROUP_ROOT, 'cgroup.controllers')))
  if (!input.daemonScope || !unifiedCgroup()) {
    return off('no_user_manager')
  }
  const find =
    input.findExecutable ?? ((name: string) => findSystemFirstExecutable(name, input.env.PATH))
  const systemdRun = find('systemd-run')
  const envBinary = find('env')
  if (!systemdRun || !envBinary) {
    return off('systemd_run_missing')
  }
  const run = input.run ?? defaultAsyncRunner
  const managerEnv = userManagerEnv(input.env)
  const launchId = sanitizeTerminalScopeId(basename(input.daemonScope, '.scope'))
  const slice = terminalSliceName(launchId)
  try {
    const created = await run(
      'busctl',
      [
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
      managerEnv
    )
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
      const probe = await run(
        systemdRun,
        [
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
        managerEnv
      )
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
    await run('systemctl', ['--user', '--no-block', 'stop', slice], managerEnv)
    return off('slice_unavailable', probeTimedOut)
  } catch {
    return off('slice_unavailable')
  }
}
