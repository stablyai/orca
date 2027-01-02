import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isTerminalDropWindowsPathLike } from '../../../../../../shared/terminal/input/image-path-paste'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import type { TerminalTargetShell } from '../../../../../../shared/shell/launch/shell-path-quoting'
import { resolveWindowsShellStartupFamily } from '../../../../../../shared/shell/launch/windows-terminal-shell'
import { useAppStore } from '@/store/index'
import { isWindowsUserAgent } from '../../../../app-shell/platform/user-agent-platform'
import { isTerminalPaneInputReadByAgent } from '../../host-state/terminal-pane-local-windows-conpty'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'

type TerminalDropPane = {
  runtimeEnvironmentId: string | null | undefined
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
  if (pane.runtimeEnvironmentId?.trim() && worktreePath) {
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
  runtimeEnvironmentId,
  worktreeId,
  tabId,
  leafId,
  transport
}: TerminalDropPane): TerminalTargetShell {
  const state = useAppStore.getState()
  // A paired host starts its own shell; a tab's shellOverride there is only this client's setting.
  if (runtimeEnvironmentId || isTerminalPaneInputReadByAgent(state, `${tabId}:${leafId}`)) {
    // An agent strips plain double quotes itself but reads a shell's escapes as part of the path.
    return 'windows'
  }
  const tab = state.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
  const paneShell = transport.getLocalSessionMetadata?.()?.shellOverride ?? tab?.shellOverride
  const family = resolveWindowsShellStartupFamily(paneShell ?? state.settings?.terminalWindowsShell)
  return family === 'posix' ? 'git-bash' : family
}

/** True only with confirmed shell-foreground evidence, never on alt-screen or live-agent panes. */
export function isTerminalDropConfirmedShellForeground({
  tabId,
  leafId,
  isAlternateBuffer
}: {
  tabId: string
  leafId: string
  isAlternateBuffer: boolean
}): boolean {
  if (isAlternateBuffer) {
    return false
  }
  let paneKey: string
  try {
    paneKey = makePaneKey(tabId, leafId)
  } catch {
    return false
  }
  const state = useAppStore.getState()
  if (isTerminalPaneInputReadByAgent(state, paneKey)) {
    return false
  }
  return state.paneForegroundAgentByPaneKey?.[paneKey]?.shellForeground === true
}
