import {
  isPosixAbsolutePath,
  isWindowsAbsolutePathLike
} from '../../file-access/cross-platform-path'

// Git Bash reports `/c/...` for a native Windows process; that is still this OS.
const MSYS_DRIVE_PATH = /^\/[A-Za-z](?:\/|$)/

/** A session id names a transcript on the OS that recorded it; WSL and Windows agents cannot read each other's. */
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
