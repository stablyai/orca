import {
  isPosixAbsolutePath,
  isWindowsAbsolutePathLike
} from '../../file-access/cross-platform-path'
import { isWslUncPath } from '../../file-access/wsl-paths'

// Git Bash reports `/c/...` for a native Windows process; that is still this OS.
const MSYS_DRIVE_PATH = /^\/[A-Za-z](?:\/|$)/
const DRIVE_PATH = /^[A-Za-z]:[\\/]/

function isLinuxPathOnWindows(path: string): boolean {
  return (isPosixAbsolutePath(path) && !MSYS_DRIVE_PATH.test(path)) || isWslUncPath(path)
}

/** A session id names a transcript on the OS that recorded it; WSL and Windows agents cannot read each other's. */
export function agentSessionRecordedOnAnotherOs(
  session: { cwd?: string; transcriptPath?: string },
  agentHostPlatform: NodeJS.Platform | null | undefined
): boolean {
  if (!agentHostPlatform) {
    return false
  }
  const { cwd, transcriptPath } = session
  if (agentHostPlatform === 'win32') {
    // Why the transcript too: a bridge can report a WSL agent's folder in Windows form.
    return Boolean(
      (cwd && isPosixAbsolutePath(cwd) && !MSYS_DRIVE_PATH.test(cwd)) ||
      (transcriptPath && isLinuxPathOnWindows(transcriptPath))
    )
  }
  return Boolean(
    (cwd && isWindowsAbsolutePathLike(cwd)) || (transcriptPath && DRIVE_PATH.test(transcriptPath))
  )
}
