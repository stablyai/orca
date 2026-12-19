import { WINDOWS_CMD_SAFE_PATH } from './windows-hook-command'
import { wrapWindowsGuardedBatchHookCommand } from './windows-guarded-cmd-hook-command'

// UNC paths cannot be started consistently by all Windows hook hosts.
const WINDOWS_DRIVE_LETTER_PATH = /^[A-Za-z]:\\/

/** Bare paths avoid guessing which Windows shell the hook host uses. */
export function wrapWindowsDirectCmdHookCommand(scriptPath: string): string | null {
  if (!WINDOWS_CMD_SAFE_PATH.test(scriptPath) || !WINDOWS_DRIVE_LETTER_PATH.test(scriptPath)) {
    return null
  }
  // The script owns failure handling; PowerShell 5.1 cannot parse a shell-level `||`.
  return scriptPath.replaceAll('\\', '/')
}

/** Routes batch hook callers through the shared pane-and-target Windows guard. */
export function wrapWindowsBatchHookCommand(
  scriptPath: string,
  options: { fallbackStdout?: string; stdinMayStayOpen?: boolean } = {}
): string {
  return wrapWindowsGuardedBatchHookCommand(scriptPath, {
    quoting: 'quoted',
    fallbackStdout: options.fallbackStdout,
    stdinMayStayOpen: options.stdinMayStayOpen
  })
}
