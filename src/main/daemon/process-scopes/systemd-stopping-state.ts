import { resolveStandaloneRuntimeDir } from './app-provider-owner-scope'
import { systemctlEnv } from './daemon-scope-death-watch'
import {
  defaultTerminalScopeAsyncRunner,
  type TerminalScopeAsyncRunner
} from './terminal-slice-binding'

async function managerIsStopping(
  scopeArgs: string[],
  env: NodeJS.ProcessEnv,
  run: TerminalScopeAsyncRunner
): Promise<boolean> {
  try {
    // Exits non-zero for every state but `running`, so only the printed state counts.
    const { stdout } = await run('systemctl', [...scopeArgs, 'is-system-running'], env)
    return stdout.trim() === 'stopping'
  } catch {
    return false
  }
}

/** The manager's own socket is enough: the session bus may stop before the terminals do. */
async function userManagerIsStopping(run: TerminalScopeAsyncRunner): Promise<boolean> {
  const uid = process.getuid?.()
  const env = systemctlEnv()
  const canonicalDir = uid === undefined ? null : `/run/user/${uid}`
  const runtimeDir = await resolveStandaloneRuntimeDir(env, canonicalDir, true)
  return managerIsStopping(
    ['--user'],
    runtimeDir ? { ...env, XDG_RUNTIME_DIR: runtimeDir } : env,
    run
  )
}

/**
 * Whether systemd is taking this host, or this user's manager, down. systemd queues shutdown before
 * it stops any terminal scope, so a scope's exit always finds the state already set (#51103).
 * A read that began before a caller's exit may predate the shutdown, so the caller waits for the
 * next one, which every exit of the burst shares.
 */
export function createSystemdStoppingReader(
  run: TerminalScopeAsyncRunner = defaultTerminalScopeAsyncRunner
): () => Promise<boolean> {
  let running: Promise<unknown> = Promise.resolve()
  let next: Promise<boolean> | null = null
  return () => {
    if (!next) {
      next = running.then(async () => {
        next = null
        const [user, system] = await Promise.all([
          userManagerIsStopping(run),
          managerIsStopping([], process.env, run)
        ])
        return user || system
      })
      running = next
    }
    return next
  }
}

/** Shared by every adapter; undefined where systemd cannot run. */
export const readSystemdStopping =
  process.platform === 'linux' ? createSystemdStoppingReader() : undefined
