import { isTerminalDropWindowsPathLike } from '../../../../../../shared/terminal/input/image-path-paste'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { isWindowsUserAgent } from '../../../../app-shell/platform/user-agent-platform'
import {
  resolveAvailableWindowsTerminalShell,
  resolveWindowsShellStartupFamily
} from '../../../../../../shared/shell/launch/windows-terminal-shell'

export type TerminalTargetShell = 'posix' | 'windows'
export type TerminalDropTextShellFamily = 'posix' | 'cmd' | 'powershell'

export function resolveTerminalDropTextShellFamily({
  targetShell,
  shellOverride,
  gitBashAvailable
}: {
  targetShell: TerminalTargetShell
  shellOverride: string | null | undefined
  gitBashAvailable?: boolean
}): TerminalDropTextShellFamily {
  if (targetShell === 'posix') {
    return 'posix'
  }
  const availableShell = resolveAvailableWindowsTerminalShell(shellOverride, gitBashAvailable)
  return resolveWindowsShellStartupFamily(availableShell ?? shellOverride)
}

export function getTerminalTargetShellForWorktreePath(worktreePath: string): TerminalTargetShell {
  if (isWslUncPath(worktreePath)) {
    return 'posix'
  }
  return isTerminalDropWindowsPathLike(worktreePath) ? 'windows' : 'posix'
}

export function resolveTerminalDropTargetShell({
  activeRuntimeEnvironmentId,
  worktreePath,
  connectionId,
  userAgent
}: {
  activeRuntimeEnvironmentId: string | null | undefined
  worktreePath: string | null | undefined
  connectionId: string | null | undefined
  userAgent?: string
}): TerminalTargetShell {
  if (activeRuntimeEnvironmentId?.trim() && worktreePath) {
    return getTerminalTargetShellForWorktreePath(worktreePath)
  }
  // Why: only a relay-era SSH row still has a connectionId, and its pane cannot accept input.
  if (typeof connectionId === 'string') {
    return 'posix'
  }
  if (worktreePath && isWslUncPath(worktreePath)) {
    return 'posix'
  }
  return isWindowsUserAgent(userAgent) ? 'windows' : 'posix'
}
