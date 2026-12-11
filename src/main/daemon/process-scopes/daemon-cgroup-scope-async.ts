import { access, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { SYSTEMD_BOOT_PATH } from './daemon-cgroup-scope'
import { userManagerOutlivesCallerAsync } from './daemon-user-manager-lifetime'

const SYSTEMD_RUN_BINARY = 'systemd-run'
const SYSTEMD_RUN_PROBE_TIMEOUT_MS = 2_000
const CANONICAL_USER_RUNTIME_DIR =
  typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : null

let cachedScopeSupportPromise: Promise<boolean> | null = null

async function hasReachableBusAsync(runtimeDir: string): Promise<boolean> {
  try {
    return (await stat(join(runtimeDir, 'bus'))).isSocket()
  } catch {
    return false
  }
}

async function resolveUserRuntimeDirAsync(env: NodeJS.ProcessEnv): Promise<string | null> {
  if (CANONICAL_USER_RUNTIME_DIR && (await hasReachableBusAsync(CANONICAL_USER_RUNTIME_DIR))) {
    return CANONICAL_USER_RUNTIME_DIR
  }
  const envRuntimeDir = env.XDG_RUNTIME_DIR?.trim()
  if (
    envRuntimeDir &&
    envRuntimeDir !== CANONICAL_USER_RUNTIME_DIR &&
    (await hasReachableBusAsync(envRuntimeDir))
  ) {
    return envRuntimeDir
  }
  return null
}

async function probeDurableDaemonScopeSupport(): Promise<boolean> {
  if (process.platform !== 'linux') {
    return false
  }
  const hasSystemdBoot = await access(SYSTEMD_BOOT_PATH).then(
    () => true,
    () => false
  )
  if (!hasSystemdBoot) {
    return false
  }
  if (!(await resolveUserRuntimeDirAsync(process.env))) {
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

/** Async, memoized check for durable systemd user-scope support so Electron main never blocks on systemd-run/loginctl. */
export function isDurableDaemonScopeSupportedAsync(): Promise<boolean> {
  return (cachedScopeSupportPromise ??= probeDurableDaemonScopeSupport())
}
