import { rm } from 'node:fs/promises'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import {
  offlineGitEnv,
  promptGuardGitEnv
} from '../../git/command-runner/git-environment/git-process-env'
import { pluginGitRuntime, withPluginGitRuntime, assertPluginGitDistro } from './plugin-git-runtime'
import type { PluginGitBytesRunner } from './plugin-git-tree'

const PLUGIN_GIT_TIMEOUT_MS = 120_000
export async function removePluginGitTemp(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(
    (error: unknown) => console.warn('[plugins] temporary Git cleanup failed', error)
  )
}

function pluginGitOptions(offline: boolean) {
  const { wslDistro } = pluginGitRuntime()
  const env = offline
    ? offlineGitEnv()
    : { ...process.env, GIT_ALLOW_PROTOCOL: pluginGitAllowedProtocols() }
  if (wslDistro) {
    for (const key of Object.keys(env)) {
      if (/^GIT_SSH(_COMMAND)?$/i.test(key)) {
        delete env[key]
      }
    }
    Object.assign(env, { WSL_UTF8: '1', GIT_ASKPASS: '', SSH_ASKPASS: '' })
  }
  return {
    env: wslDistro ? promptGuardGitEnv(env) : env,
    wslDistro,
    hostGit: !wslDistro ? (true as const) : undefined,
    skipWslDriveCheckoutProbe: true as const,
    terminationBarrier: true
  }
}

function repositoryArgs(args: string[]): string[] {
  const { guestRepository } = pluginGitRuntime()
  return guestRepository ? ['-c', `safe.directory=${guestRepository}`, ...args] : args
}

export async function pluginGitBuffer(
  args: string[],
  options: { cwd: string; timeout: number; maxBuffer: number; stdin?: string }
) {
  const { wslDistro } = pluginGitRuntime()
  if (wslDistro) {
    await assertPluginGitDistro(wslDistro)
  }
  return gitExecFileAsyncBuffer(repositoryArgs(args), {
    ...options,
    ...pluginGitOptions(true),
    signal: pluginGitShutdown.signal
  })
}

export const mainProcessGitBytes: PluginGitBytesRunner = async (args, options) =>
  (
    await pluginGitBuffer(args, {
      cwd: options.cwd,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBytes,
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {})
    })
  ).stdout

/** Overrides any user `protocol.<helper>.allow`, so an insteadOf rewrite cannot reach a custom
 *  git-remote-* helper; a stricter inherited allowlist still narrows it. */
export function pluginGitAllowedProtocols(inherited = process.env.GIT_ALLOW_PROTOCOL): string {
  const allowed = ['https', 'ssh']
  if (inherited === undefined) {
    return allowed.join(':')
  }
  const narrowed = new Set(inherited.split(':'))
  // An empty list allows no transport, matching Git's reading of an empty variable.
  return allowed.filter((name) => narrowed.has(name)).join(':')
}

const pluginGitShutdown = new AbortController()

/** Stops every running and later plugin Git call so no clone outlives the app. */
export function abortPluginGitForShutdown(): void {
  pluginGitShutdown.abort()
}

/** Runs system Git with argv-only invocation so credential helpers and SSH
 * remotes work without exposing an executable remote-helper surface. */
export async function runPluginGit(
  args: string[],
  cwd: string,
  signal?: AbortSignal,
  stdin?: string
): Promise<string> {
  return withPluginGitRuntime(async () => {
    const { stdout } = await gitExecFileAsync(repositoryArgs(args), {
      cwd,
      ...(stdin !== undefined ? { stdin } : {}),
      ...pluginGitOptions(false),
      timeout: PLUGIN_GIT_TIMEOUT_MS,
      signal: signal
        ? AbortSignal.any([signal, pluginGitShutdown.signal])
        : pluginGitShutdown.signal
    })
    return stdout.trim()
  })
}
