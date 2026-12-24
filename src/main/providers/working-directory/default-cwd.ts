import { homedir } from 'node:os'

import { recognizeAgentProcessFromCommandLine } from '../../../shared/agent-status/process/agent-process-recognition'
import { parseWslUncPath, toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import { isRootLikePath, isWindowsDriveRoot } from './path-safety'

function homeDrivePath(env: NodeJS.ProcessEnv): string | null {
  if (!env.HOMEDRIVE || !env.HOMEPATH) {
    return null
  }
  return `${env.HOMEDRIVE}${env.HOMEPATH}`
}

export function isSafeImplicitPtyCwd(path: string | null | undefined): path is string {
  return !isRootLikePath(path)
}

export function resolveSafePtyDefaultCwd(env: NodeJS.ProcessEnv = process.env): string {
  const candidates =
    process.platform === 'win32'
      ? [env.USERPROFILE, homeDrivePath(env), homedir()]
      : [env.HOME, homedir()]
  const selected = candidates.find(isSafeImplicitPtyCwd)
  // Root fallback can trigger runaway discovery; refuse when no safe home exists.
  if (!selected) {
    // Record candidate values so malformed home environments remain diagnosable.
    console.error(
      '[pty-default-cwd] No safe default working directory for terminal launch; every home candidate resolved to a root-like path.',
      { platform: process.platform, candidates }
    )
    throw new Error('No safe default working directory is available for terminal launch.')
  }
  return selected
}

/** A recognized agent started at a filesystem root walks the whole disk (#7403). */
export function isUnsafeAgentStartupCwd(cwd: string, command: string | undefined): boolean {
  // A WSL drive mount (`\\wsl.localhost\<distro>\mnt\c`) is the whole Windows drive.
  const wslLinuxPath = parseWslUncPath(cwd)?.linuxPath
  const effectiveCwd = (wslLinuxPath && toWindowsWslDrivePath(wslLinuxPath)) || cwd
  return isRootLikePath(effectiveCwd) && recognizeAgentProcessFromCommandLine(command) !== null
}

export function assertSafeAgentStartupCwd(
  cwd: string | undefined,
  command: string,
  options: { allowExplicitWindowsDriveRoot?: boolean } = {}
): void {
  if (isSafeImplicitPtyCwd(cwd)) {
    return
  }
  // Explicit Windows drive-root workspaces (e.g. D:\, mapped shares) are user-chosen, not implicit fallbacks (#35193).
  if (options.allowExplicitWindowsDriveRoot && isWindowsDriveRoot(cwd)) {
    return
  }
  throw new Error(
    `Automatic agent startup command "${command}" requires a non-root workspace working directory.`
  )
}
