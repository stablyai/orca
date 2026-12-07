import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { resolveHostAgentStartupShell } from '../../../../../shared/shell/launch/windows-terminal-shell'
import type { AgentStartupShell } from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'

/** The shell family a new terminal on the chat's host opens; null when it isn't known. */
export function useNativeChatHostShell(target: RuntimeClientTarget): AgentStartupShell | null {
  return useAppStoreWithHostStatuses((s, statuses) => {
    const status =
      target.kind === 'environment'
        ? lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, target.environmentId))
        : null
    const platform = target.kind === 'local' ? getRendererAppPlatform() : status?.hostPlatform
    if (!platform) {
      return null
    }
    return (
      resolveHostAgentStartupShell({
        platform,
        isRemote: target.kind !== 'local',
        hostTerminalWindowsShell:
          target.kind === 'local' ? s.settings?.terminalWindowsShell : status?.terminalWindowsShell,
        gitBashAvailable:
          target.kind === 'local' ? readLocalGitBashAvailability() : status?.gitBashAvailable
      }) ?? (platform === 'win32' ? null : 'posix')
    )
  })
}
