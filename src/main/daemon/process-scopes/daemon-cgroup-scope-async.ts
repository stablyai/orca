import { access, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import { SYSTEMD_BOOT_PATH, type ScopeProbeDeps } from './daemon-cgroup-scope'
import { cgroupIsInsideUserManager } from './daemon-user-manager-lifetime'

const SYSTEMD_RUN_BINARY = 'systemd-run'
const SYSTEMD_RUN_PROBE_TIMEOUT_MS = 2_000
const LINGER_PROBE_TIMEOUT_MS = 2_000
const CANONICAL_USER_RUNTIME_DIR =
  typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : null

type SystemdRunVersionProbeAsync = (
  binary: string,
  timeoutMs: number
) => Promise<Pick<ProcessResult, 'code' | 'timedOut'>>

let cachedSystemdRunVersionProbe: Promise<boolean> | null = null

async function hasReachableBusAsync(runtimeDir: string): Promise<boolean> {
  try {
    return (await stat(join(runtimeDir, 'bus'))).isSocket()
  } catch {
    return false
  }
}

async function resolveUserRuntimeDirAsync(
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

export async function isDurableDaemonScopeSupportedAsync(
  deps: Omit<ScopeProbeDeps, 'runVersionProbe' | 'outlivesCaller'> & {
    runVersionProbe?: SystemdRunVersionProbeAsync
    outlivesCaller?: () => boolean | Promise<boolean>
  } = {}
): Promise<boolean> {
  const {
    env = process.env,
    platform = process.platform,
    systemdBootPath = SYSTEMD_BOOT_PATH,
    runVersionProbe,
    outlivesCaller = userManagerOutlivesCallerAsync
  } = deps
  if (platform !== 'linux') {
    return false
  }
  const canonicalDir =
    deps.canonicalRuntimeDir !== undefined ? deps.canonicalRuntimeDir : CANONICAL_USER_RUNTIME_DIR
  const [hasSystemdBoot, runtimeDir] = await Promise.all([
    access(systemdBootPath)
      .then(() => true)
      .catch(() => false),
    resolveUserRuntimeDirAsync(env, canonicalDir)
  ])
  if (!hasSystemdBoot || !runtimeDir || !(await outlivesCaller())) {
    return false
  }
  if (runVersionProbe) {
    try {
      const probe = await runVersionProbe(SYSTEMD_RUN_BINARY, SYSTEMD_RUN_PROBE_TIMEOUT_MS)
      return probe.code === 0 && !probe.timedOut
    } catch {
      return false
    }
  }
  // Cache the static binary version probe so repeated daemon launches skip respawning systemd-run.
  cachedSystemdRunVersionProbe ??= runProcess({
    program: SYSTEMD_RUN_BINARY,
    args: ['--version'],
    stdio: 'ignore',
    timeoutMs: SYSTEMD_RUN_PROBE_TIMEOUT_MS
  })
    .then((probe) => probe.code === 0 && !probe.timedOut)
    .catch(() => false)
  return cachedSystemdRunVersionProbe
}
