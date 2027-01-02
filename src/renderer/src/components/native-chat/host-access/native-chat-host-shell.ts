import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import { resolveWorktreeExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { resolveHostAgentStartupShell } from '#shared/shell/launch/windows-terminal-shell'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { nativeChatSignInRunsInWsl } from './native-chat-terminal-sign-in'

/** The shell family a new terminal on the chat's host opens; null when it isn't known. With
 *  `worktreeId`, a local WSL workspace's terminal opens its distro's shell, as Play's does;
 *  `worktreePath` stands in for a workspace with no row (the floating one). With `signIn`, the
 *  shell the chat agent's sign-in terminal in that workspace opens. */
export function useNativeChatHostShell(
  target: RuntimeClientTarget,
  worktreeId?: string | null,
  worktreePath?: string | null,
  signIn?: { agent: string; worktreeId: string | null }
): AgentStartupShell | null {
  return useAppStoreWithHostStatuses((s, statuses) => {
    const status =
      target.kind === 'environment'
        ? lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, target.environmentId))
        : null
    let platform = target.kind === 'local' ? getRendererAppPlatform() : status?.hostPlatform
    if (target.kind === 'local' && platform === 'win32' && worktreeId) {
      const path = findWorktreeById(s, worktreeId)?.path ?? worktreePath ?? undefined
      const fact = resolveWorktreeExecutionHostPlatform(s, statuses, worktreeId, path)
      // A \\wsl$ cwd opens wsl.exe even under a Windows-host project runtime.
      if (path && isWslUncPath(path)) {
        platform = 'linux'
      } else if (fact.kind === 'known' && fact.hostKind === 'local') {
        platform = fact.platform
      }
    }
    if (!platform) {
      return null
    }
    const hostShell =
      resolveHostAgentStartupShell({
        platform,
        isRemote: target.kind !== 'local',
        hostTerminalWindowsShell:
          target.kind === 'local' ? s.settings?.terminalWindowsShell : status?.terminalWindowsShell,
        gitBashAvailable:
          target.kind === 'local' ? readLocalGitBashAvailability() : status?.gitBashAvailable
      }) ?? (platform === 'win32' ? null : 'posix')
    // The host's shell setting can name a Windows shell while the workspace's terminals run in WSL.
    return hostShell !== 'posix' &&
      signIn &&
      !isTuiAgent(signIn.agent) &&
      signIn.worktreeId !== null &&
      nativeChatSignInRunsInWsl(s, statuses, target, signIn.worktreeId)
      ? 'posix'
      : hostShell
  })
}
