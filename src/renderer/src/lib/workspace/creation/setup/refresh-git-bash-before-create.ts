import { useAppStore } from '@/store/index'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import { refreshLocalGitBash } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { isWindowsRendererRuntime } from '@/store/terminals/tabs/creation/terminal-workspace-routing'
import { isWindowsGitBashShell } from '../../../../../../shared/shell/launch/windows-terminal-shell'

/** Call when a create starts, before any command is quoted: the window and the host then agree on a
 *  just-installed Git Bash. Never awaited, so creating a workspace does not wait on the disk. */
export function refreshGitBashBeforeCreate(): void {
  const { settings, pendingWorktreeCreations } = useAppStore.getState()
  if (
    !isWindowsRendererRuntime() ||
    !isWindowsGitBashShell(settings?.terminalWindowsShell) ||
    readLocalGitBashAvailability() === true ||
    // A running create already quoted its agent command for the current answer.
    Object.values(pendingWorktreeCreations).some(({ status }) => status === 'creating')
  ) {
    return
  }
  void refreshLocalGitBash()
}
