import { isTerminalDropWindowsPathLike } from '../../../../../../shared/terminal/input/image-path-paste'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { TerminalTargetShell } from '../../../../../../shared/shell/launch/shell-path-quoting'
import { resolveWindowsShellStartupFamily } from '../../../../../../shared/shell/launch/windows-terminal-shell'
import { useAppStore } from '@/store/index'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isWindowsUserAgent } from '../../../../app-shell/platform/user-agent-platform'
import { isTerminalPaneInputReadByAgent } from '../../host-state/terminal-pane-local-windows-conpty'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'

type TerminalDropPane = {
  activeRuntimeEnvironmentId: string | null | undefined
  worktreeId: string
  tabId: string
  leafId: string
  transport: Pick<PtyTransport, 'getLocalSessionMetadata'>
}

export function resolveTerminalDropTargetShell({
  worktreePath,
  connectionId,
  userAgent,
  ...pane
}: TerminalDropPane & {
  worktreePath: string | null | undefined
  connectionId: string | null | undefined
  userAgent?: string
}): TerminalTargetShell {
  if (pane.activeRuntimeEnvironmentId?.trim() && worktreePath) {
    return isTerminalDropWindowsPathLike(worktreePath) ? resolveWindowsPaneShell(pane) : 'posix'
  }
  // Why: only a relay-era SSH row still has a connectionId, and its pane cannot accept input.
  if (typeof connectionId === 'string') {
    return 'posix'
  }
  if (worktreePath && isWslUncPath(worktreePath)) {
    return 'posix'
  }
  return isWindowsUserAgent(userAgent) ? resolveWindowsPaneShell(pane) : 'posix'
}

function resolveWindowsPaneShell({
  activeRuntimeEnvironmentId,
  worktreeId,
  tabId,
  leafId,
  transport
}: TerminalDropPane): TerminalTargetShell {
  const state = useAppStore.getState()
  if (isTerminalPaneInputReadByAgent(state, `${tabId}:${leafId}`)) {
    // An agent strips plain double quotes itself but reads a shell's escapes as part of the path.
    return 'windows'
  }
  const tab = state.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
  // This client's setting cannot describe a paired host's shell.
  const defaultShell = activeRuntimeEnvironmentId
    ? lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(activeRuntimeEnvironmentId))
        ?.terminalWindowsShell
    : state.settings?.terminalWindowsShell
  const shell =
    transport.getLocalSessionMetadata?.()?.shellOverride ?? tab?.shellOverride ?? defaultShell
  if (activeRuntimeEnvironmentId && !shell) {
    return 'windows'
  }
  const family = resolveWindowsShellStartupFamily(shell)
  return family === 'posix' ? 'git-bash' : family
}
