import { access, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { SYSTEMD_BOOT_PATH } from './daemon-cgroup-scope'
import { cgroupIsInsideUserManager } from './daemon-user-manager-lifetime'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'

const SYSTEMD_RUN_BINARY = 'systemd-run'
const SYSTEMD_RUN_PROBE_TIMEOUT_MS = 2_000
const LINGER_PROBE_TIMEOUT_MS = 2_000

const CANONICAL_USER_RUNTIME_DIR =
  typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : null

async function hasReachableBusAsync(runtimeDir: string): Promise<boolean> {
  try {
    return (await stat(join(runtimeDir, 'bus'))).isSocket()
  } catch {
    return false
  }
}

export async function resolveUserRuntimeDirAsync(
  env: NodeJS.ProcessEnv,
  canonicalDir: string | null = CANONICAL_USER_RUNTIME_DIR
): Promise<string | null> {
  if (canonicalDir && (await hasReachableBusAsync(canonicalDir))) {
    return canonicalDir
  }
  if (env.XDG_RUNTIME_DIR && (await hasReachableBusAsync(env.XDG_RUNTIME_DIR))) {
    return env.XDG_RUNTIME_DIR
  }
  return null
}

export async function userManagerEnvAsync(
  env: NodeJS.ProcessEnv,
  canonicalRuntimeDir: string | null = CANONICAL_USER_RUNTIME_DIR
): Promise<NodeJS.ProcessEnv> {
  const runtimeDir = await resolveUserRuntimeDirAsync(env, canonicalRuntimeDir)
  const next: NodeJS.ProcessEnv = runtimeDir ? { ...env, XDG_RUNTIME_DIR: runtimeDir } : { ...env }
  removeChromiumDisabledSessionBus(next)
  return next
}

async function userManagerOutlivesCallerAsync(): Promise<boolean> {
  const uid = process.getuid?.() ?? null
  if (uid === null) {
    return false
  }
  try {
    if (cgroupIsInsideUserManager(await readFile('/proc/self/cgroup', 'utf8'), uid)) {
      return true
    }
  } catch {
    // Unreadable membership proves nothing; linger alone decides.
  }
  let lingering = false
  try {
    const probe = await runProcess({
      program: 'loginctl',
      args: ['show-user', String(uid), '-p', 'Linger', '--value'],
      stdio: ['ignore', 'pipe', 'ignore'],
      timeoutMs: LINGER_PROBE_TIMEOUT_MS
    })
    lingering = probe.code === 0 && !probe.timedOut && probe.stdout.trim() === 'yes'
  } catch {
    // An unavailable linger probe cannot establish durable scope ownership.
  }
  if (!lingering) {
    console.warn(
      '[daemon] daemon-scope-unavailable: linger off; the terminal daemon stays in this ' +
        "process's cgroup. Run `loginctl enable-linger` so terminals survive a service restart."
    )
  }
  return lingering
}

/** Async sibling of isDurableDaemonScopeSupported so main does not block on systemd-run/loginctl probes. */
export async function isDurableDaemonScopeSupportedAsync(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  if (platform !== 'linux') {
    return false
  }
  try {
    await access(SYSTEMD_BOOT_PATH)
  } catch {
    return false
  }
  if (!(await resolveUserRuntimeDirAsync(env))) {
    return false
  }
  if (!(await userManagerOutlivesCallerAsync())) {
    return false
  }
  try {
    const probe = await runProcess({
      program: SYSTEMD_RUN_BINARY,
      args: ['--version'],
      stdio: 'ignore',
      timeoutMs: SYSTEMD_RUN_PROBE_TIMEOUT_MS
    })
    return probe.code === 0 && !probe.timedOut
  } catch {
    return false
  }
}
