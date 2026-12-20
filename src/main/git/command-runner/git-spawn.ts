import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { spawnNativeProcess } from '@orca/process-host/native-process-spawn'
import { recordSubprocessSpawn } from '../../diagnostics/main-thread-churn-probe'
import { startGitSpan } from '../../observability/instrumentation'
import { createAbortError } from './process-capture/abort-error'
import {
  invalidateMissingWindowsHostGit,
  resolveGitCommand,
  resolveWindowsHostGitAsync,
  type ResolvedWindowsHostGit
} from './host-routing/git-command-resolution'
import type { ResolvedCommand } from './host-routing/wsl-command-resolution'
import { pendingWslDriveCheckoutGitRouting } from './host-routing/wsl-drive-checkout-git-routing'
import { baseGitProcessEnv } from './git-environment/git-process-env'
import { prepareWindowsHostGitEnvironment } from './host-routing/windows-host-git-environment'
import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { acquireGitAdmission } from './admission/git-subprocess-admission'
import { classifyGitCommand } from '../../../shared/git/commands/git-command-classification'
import { buildNetworkSshPolicyEnv } from './git-environment/git-ssh-policy-env'
import {
  admitWslGit,
  isLocalGitRuntimeRouterInstalled,
  noteWslGitFailure,
  routeLocalGitOptions
} from './host-routing/local-git-runtime-route'
import { gitRunsIn } from './host-routing/git-runs-in'
import { throwIfWslStopTripped } from '../../wsl/filesystem/wsl-stop-tripwire-scope'

export type GitSpawnOptions = SpawnOptions & {
  cwd: string
  wslDistro?: string
  /** Runs the host's Git even in a WSL-runtime project (local-git-runtime-route.ts); say why. */
  hostGit?: true
  admissionTier?: GitAdmissionTier
}

export async function gitSpawnAfterWindowsEnvironmentReady(
  args: string[],
  callerOptions: GitSpawnOptions
): Promise<ChildProcess> {
  const options = routeLocalGitOptions(callerOptions)
  if (options.signal?.aborted) {
    throw createAbortError()
  }
  const lineEndingsReady = pendingWslDriveCheckoutGitRouting(args, options)
  if (lineEndingsReady) {
    await lineEndingsReady
  }
  const hostPathBeforeEnvReady =
    process.platform === 'win32' ? (process.env.Path ?? process.env.PATH) : undefined
  let hostGit = await resolveWindowsHostGitAsync({
    cwd: options.cwd,
    wslDistro: options.wslDistro,
    env: options.env,
    signal: options.signal
  })
  const resolved = resolveGitCommand(args, {
    cwd: options.cwd,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...hostGit
  })
  const env = await (prepareWindowsHostGitEnvironment(resolved, options.env, options.signal) ??
    options.env)
  if (options.signal?.aborted) {
    throw createAbortError()
  }
  const envChanged = env !== options.env
  const hostPathChanged =
    process.platform === 'win32' &&
    (process.env.Path ?? process.env.PATH) !== hostPathBeforeEnvReady
  if (envChanged || hostPathChanged) {
    hostGit = await resolveWindowsHostGitAsync({
      cwd: options.cwd,
      wslDistro: options.wslDistro,
      env,
      signal: options.signal
    })
  }
  const policyEnv =
    classifyGitCommand(args) === 'network'
      ? (await buildNetworkSshPolicyEnv({ ...options, env }, args, hostGit)).env
      : env
  return withGitAdmission(
    args,
    policyEnv === options.env ? options : { ...options, env: policyEnv },
    undefined,
    hostGit
  )
}

export async function withGitAdmission(
  args: string[],
  callerOptions: GitSpawnOptions,
  spawnChild?: () => ChildProcess,
  preResolvedHostGit?: ResolvedWindowsHostGit
): Promise<ChildProcess> {
  const options = routeLocalGitOptions(callerOptions)
  const admission = admitWslGit(options)
  if (admission) {
    await admission
  }
  const span = startGitSpan({ args, cwd: options.cwd, admissionTier: options.admissionTier })
  let grant: Awaited<ReturnType<typeof acquireGitAdmission>> | null = null
  try {
    grant = await acquireGitAdmission({
      args,
      cwd: options.cwd,
      wslDistro: options.wslDistro,
      tier: options.admissionTier,
      signal: options.signal
    })
    span.setAttribute('git.queue_wait_ms', grant.queueWaitMs)
    // The same resolution gitSpawn makes; only the router can change its answer.
    let resolved: ResolvedCommand | undefined
    if (!spawnChild || isLocalGitRuntimeRouterInstalled()) {
      const hostGit =
        preResolvedHostGit !== undefined
          ? preResolvedHostGit
          : await resolveWindowsHostGitAsync({
              cwd: options.cwd,
              wslDistro: options.wslDistro,
              env: options.env,
              signal: options.signal
            })
      resolved = resolveGitCommand(args, {
        cwd: options.cwd,
        ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
        ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
        ...(options.env ? { env: options.env } : {}),
        ...hostGit
      })
      if (isLocalGitRuntimeRouterInstalled()) {
        span.setAttribute('git.runs_in', gitRunsIn(resolved))
      }
    }
    if (options.signal?.aborted) {
      grant.release()
      span.fail(createAbortError())
      throw createAbortError()
    }
    // A WSL read whose distro may have stopped since it began starts no wsl.exe.
    throwIfWslStopTripped()
    const child = spawnChild
      ? spawnChild()
      : resolved
        ? spawnResolvedGitCommand(resolved, options)
        : spawnGitProcess(args, options)
    let finalized = false
    let liveError: Error | null = null
    // wsl.exe says a distro is missing on stderr; keep a tail so the failure can name it.
    let stderrTail = ''
    const keepStderr = (chunk: Buffer | string): void => {
      stderrTail = `${stderrTail}${String(chunk)}`.slice(-2_048)
    }
    if (options.wslDistro && isLocalGitRuntimeRouterInstalled()) {
      child.stderr?.on('data', keepStderr)
    }
    const finalize = (error?: Error): void => {
      if (finalized) {
        return
      }
      finalized = true
      child.stderr?.off('data', keepStderr)
      if (error) {
        noteWslGitFailure(
          options,
          stderrTail ? new Error(`${error.message}\n${stderrTail}`) : error
        )
      }
      child.off('error', handleError)
      child.off('close', handleClose)
      grant?.release()
      if (error) {
        span.fail(error)
      } else {
        span.end()
      }
    }
    const handleError = (error: Error): void => {
      if (!child.pid) {
        if (resolved) {
          invalidateMissingWindowsHostGit(error, resolved, options.env)
        }
        finalize(error)
      } else {
        liveError = error
      }
    }
    const handleClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      const exitError =
        liveError ??
        (code === 0 && signal === null
          ? undefined
          : new Error(`git exited with ${code ?? signal ?? 'unknown'}.`))
      finalize(exitError)
    }
    child.on('error', handleError)
    child.once('close', handleClose)
    return child
  } catch (error) {
    grant?.release()
    span.fail(error instanceof Error ? error : new Error(String(error)))
    noteWslGitFailure(options, error)
    throw error
  }
}

export function spawnResolvedGitCommand(
  resolved: ResolvedCommand,
  options: GitSpawnOptions
): ChildProcess {
  const {
    wslDistro: _wslDistro,
    admissionTier: _admissionTier,
    hostGit: _hostGit,
    ...spawnOptions
  } = options
  return spawnNativeProcess(
    resolved.binary,
    resolved.args,
    {
      ...spawnOptions,
      env: baseGitProcessEnv(spawnOptions.env ?? process.env),
      windowsHide: true,
      cwd: resolved.cwd
    },
    undefined,
    recordSubprocessSpawn
  )
}

function spawnGitProcess(args: string[], options: GitSpawnOptions): ChildProcess {
  const resolved = resolveGitCommand(args, {
    cwd: options.cwd,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    ...(options.env ? { env: options.env } : {})
  })
  return spawnResolvedGitCommand(resolved, options)
}

export function gitSpawn(args: string[], callerOptions: GitSpawnOptions): ChildProcess {
  return spawnGitProcess(args, routeLocalGitOptions(callerOptions))
}
