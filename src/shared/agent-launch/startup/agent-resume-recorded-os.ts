import {
  isPosixAbsolutePath,
  isWindowsAbsolutePathLike
} from '../../file-access/cross-platform-path'
import { isWslUncPath, normalizeWindowsTranscriptPath } from '../../file-access/wsl-paths'

// Git Bash reports `/c/...` for a native Windows process; that is still this OS.
const MSYS_DRIVE_PATH = /^\/[A-Za-z](?:\/|$)/

function isLinuxPathOnWindows(path: string): boolean {
  return (isPosixAbsolutePath(path) && !MSYS_DRIVE_PATH.test(path)) || isWslUncPath(path)
}

function isWindowsTranscriptPath(path: string): boolean {
  return isWindowsAbsolutePathLike(path) || /^\/[A-Za-z]:[\\/]/.test(path)
}

/** A session id names a transcript on the OS that recorded it; WSL and Windows agents cannot read each other's. */
export function agentSessionRecordedOnAnotherOs(
  session: { cwd?: string; transcriptPath?: string },
  agentHostPlatform: NodeJS.Platform | null | undefined
): boolean {
  if (!agentHostPlatform) {
    return false
  }
  const { cwd } = session
  // Why the cwd wins: a shared config dir can hold a WSL session's transcript at a Windows path.
  if (agentHostPlatform === 'win32') {
    // Why normalize: hooks spell Windows paths `/C:/...`, which is not a Linux path.
    const transcriptPath =
      session.transcriptPath && normalizeWindowsTranscriptPath(session.transcriptPath, 'win32')
    return cwd
      ? isPosixAbsolutePath(cwd) && !MSYS_DRIVE_PATH.test(cwd)
      : Boolean(transcriptPath && isLinuxPathOnWindows(transcriptPath))
  }
  return cwd
    ? isWindowsAbsolutePathLike(cwd)
    : Boolean(session.transcriptPath && isWindowsTranscriptPath(session.transcriptPath))
}

/** A Linux session file a Windows agent can't open; a drive path or a WSL UNC share it can. */
export function sessionPathUnopenableOnHost(
  sessionPath: string | undefined,
  agentHostPlatform: NodeJS.Platform | null | undefined
): boolean {
  if (agentHostPlatform !== 'win32' || !sessionPath) {
    return false
  }
  const path = normalizeWindowsTranscriptPath(sessionPath, 'win32')
  return isPosixAbsolutePath(path) && !MSYS_DRIVE_PATH.test(path)
}
