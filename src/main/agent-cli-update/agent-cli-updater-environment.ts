import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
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
