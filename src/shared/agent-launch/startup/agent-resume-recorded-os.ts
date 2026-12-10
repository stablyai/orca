import {
  isPosixAbsolutePath,
  isWindowsAbsolutePathLike
} from '../../file-access/cross-platform-path'

// Git Bash reports `/c/...` for a native Windows process; that is still this OS.
const MSYS_DRIVE_PATH = /^\/[A-Za-z](?:\/|$)/

/**
 * A provider session id names a transcript on the OS that ran the agent. One recorded in WSL
 * (`/mnt/c/...`) does not exist for Windows' agent, nor one recorded on Windows (`C:\...`) for
 * the distro's, so after a project's runtime flips the old chat is not resumable here.
 * Unknown host OS or folder: no verdict.
 */
export function agentSessionRecordedOnAnotherOs(
  agentCwd: string | undefined,
  agentHostPlatform: NodeJS.Platform | null | undefined
): boolean {
  if (!agentCwd || !agentHostPlatform) {
    return false
  }
  if (agentHostPlatform === 'win32') {
    return isPosixAbsolutePath(agentCwd) && !MSYS_DRIVE_PATH.test(agentCwd)
  }
  return isWindowsAbsolutePathLike(agentCwd)
}
