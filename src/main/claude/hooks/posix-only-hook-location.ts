import { realpath as localRealpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { dirnamePosix, realpath } from '../../agent-hooks/installation/remote/hook-sftp-operations'

// Drive and UNC paths, foreign mounts, and any one-letter folder: WSL can mount drives at any root.
const MAYBE_WINDOWS_PATH = /^\/?[A-Za-z]:|^[\\/]{2}|^\/(?:mnt|media|run\/media|Volumes)\/|\/[a-z]\//

/** True only when no Windows Claude can read these settings; an unresolvable path counts as reachable. */
export async function isPosixOnlyHook(
  agent: AgentHookTarget,
  configPath: string,
  scriptPath: string
): Promise<boolean> {
  if (agent !== 'claude' || [configPath, scriptPath].some((p) => MAYBE_WINDOWS_PATH.test(p))) {
    return false
  }
  // A first install has only the config folder to resolve.
  for (const path of [configPath, dirname(configPath)]) {
    try {
      return !MAYBE_WINDOWS_PATH.test(await localRealpath(path))
    } catch {}
  }
  return false
}

/** Remote settings and script share one home, so the settings path answers for both. */
export async function isPosixOnlyRemoteHook(
  agent: AgentHookTarget,
  sftp: SFTPWrapper,
  configPath: string
): Promise<boolean> {
  if (agent !== 'claude' || MAYBE_WINDOWS_PATH.test(configPath)) {
    return false
  }
  for (const path of [configPath, dirnamePosix(configPath)]) {
    try {
      return !MAYBE_WINDOWS_PATH.test(await realpath(sftp, path))
    } catch {}
  }
  return false
}
