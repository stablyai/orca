import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { normalizePathEntry } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { resolvePathEnvKey } from '../pty/environment/windows-path-segment-merge'
import { windowsPathSegmentKey } from '../startup/shell-environment/windows-shell-path-ownership'
import { getSystem32Dir } from '../windows/windows-command-paths'

/**
 * On Windows, puts System32 first on Codex's updater PATH. Its install.ps1 calls `tar` with drive
 * paths; Git for Windows' GNU tar, often earlier on PATH, reads `C:\...` as a remote host and the
 * update fails. Other updaters keep their PATH: System32's bash.exe would shadow Git's bash.
 */
export function agentCliUpdaterEnvironment(
  agent: AgentCliUpdateAgent,
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  if (platform !== 'win32' || agent !== 'codex') {
    return env
  }
  const key = resolvePathEnvKey(env, platform)
  const system32 = getSystem32Dir(env)
  const system32Key = windowsPathSegmentKey(system32)
  const rest = (env[key] ?? '').split(';').filter((dir) => {
    const entry = normalizePathEntry('win32', dir)
    return entry !== '' && windowsPathSegmentKey(entry) !== system32Key
  })
  return { ...env, [key]: [system32, ...rest].join(';') }
}

const RESOLVE_UPDATER_PROGRAM_TIMEOUT_MS = 10_000

/** Where the package manager that owns a CLI is installed, found as the CLI itself was. */
export async function resolveUpdaterProgram(
  command: string,
  env: Record<string, string>,
  timeoutMs: number = RESOLVE_UPDATER_PROGRAM_TIMEOUT_MS
): Promise<string> {
  const homePath = env.HOME ?? env.USERPROFILE
  let timer: ReturnType<typeof setTimeout> | undefined
  // Reject even if a mounted PATH directory hangs so the caller's finally releases the installer permit.
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timed out locating ${command} on PATH`))
    }, timeoutMs)
    timer.unref?.()
  })
  try {
    return await Promise.race([
      resolveCliCommandAsync(command, {
        pathEnv: env.PATH ?? env.Path ?? null,
        ...(homePath ? { homePath } : {})
      }),
      deadline
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}
