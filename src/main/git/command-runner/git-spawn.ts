import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { spawnNativeProcess } from '@orca/process-host/native-process-spawn'
import { recordSubprocessSpawn } from '../../diagnostics/main-thread-churn-probe'
import { startGitSpan } from '../../observability/instrumentation'
import { createAbortError } from './process-capture/abort-error'
import { resolveGitCommand } from './host-routing/git-command-resolution'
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
import { withSettingsProxyEnv } from '../../network/configured-proxy-child-env'
import { gitProxyBypassConfigArgs } from './git-environment/git-proxy-bypass-args'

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
  const resolved = resolveGitCommand(args, {
    cwd: options.cwd,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.env ? { env: options.env } : {})
  })
  const env = await (prepareWindowsHostGitEnvironment(resolved, options.env, options.signal) ??
    options.env)
  if (options.signal?.aborted) {
    throw createAbortError()
  }
  const network = classifyGitCommand(args) === 'network'
  // A WSL guest cannot reach this computer's proxy; it uses the distro's own settings.
  const proxiedEnv = network && !resolved.wsl ? withSettingsProxyEnv(env) : env
  const policyEnv = network
    ? (await buildNetworkSshPolicyEnv({ ...options, env: proxiedEnv }, args)).env
    : proxiedEnv
  const proxyBypassArgs = network && !resolved.wsl ? gitProxyBypassConfigArgs() : []
  return withGitAdmission(
    proxyBypassArgs.length ? [...proxyBypassArgs, ...args] : args,
    policyEnv === options.env ? options : { ...options, env: policyEnv }
  )
}

export async function withGitAdmission(
  args: string[],
  callerOptions: GitSpawnOptions,
  spawnChild?: () => ChildProcess
): Promise<ChildProcess> {
  const options = routeLocalGitOptions(callerOptions)
  const spawnRouted = spawnChild ?? (() => gitSpawn(args, options))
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
    // The same resolution gitSpawn makes, for the span only; only the router can change its answer.
    if (isLocalGitRuntimeRouterInstalled()) {
      span.setAttribute(
        'git.runs_in',
        gitRunsIn(
          resolveGitCommand(args, {
            cwd: options.cwd,
            ...(options.wslDistro ? { wslDistro: options.wslDistro } : {})
          })
        )
      )
    }
    if (options.signal?.aborted) {
      grant.release()
      span.fail(createAbortError())
      throw createAbortError()
    }
    // A WSL read whose distro may have stopped since it began starts no wsl.exe.
    throwIfWslStopTripped()
    const child = spawnRouted()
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

export function gitSpawn(args: string[], callerOptions: GitSpawnOptions): ChildProcess {
  const options = routeLocalGitOptions(callerOptions)
  const { wslDistro, admissionTier: _admissionTier, hostGit: _hostGit, ...spawnOptions } = options
  const resolved = resolveGitCommand(args, {
    cwd: options.cwd,
    ...(wslDistro ? { wslDistro } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    ...(spawnOptions.env ? { env: spawnOptions.env } : {})
  })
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
