import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { isRuntimeHostKnownUnreachable } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { isRemoteClientLayoutWorkspace } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import {
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { LAYOUT_REMOTE_CLIENT_CAPABILITY } from '#shared/workspace-layout/published-layout/layout-intents-capability'
import { isWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'

/** False where this window only mirrors the host's terminal: a restart there just reconnects to the old Codex. A terminal without a known tab counts as mirrored. */
export function canRestartCodexPane(
  ptyId: string,
  tabId: string | undefined,
  statuses: RuntimeStatuses
): boolean {
  const environmentId = getRemoteRuntimePtyEnvironmentId(ptyId)
  if (!environmentId || (tabId && !isWebTerminalSurfaceTabId(tabId))) {
    return true
  }
  if (isWebClientLocation()) {
    return false
  }
  const status = lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, environmentId))
  return !status || Boolean(status.capabilities?.includes(LAYOUT_REMOTE_CLIENT_CAPABILITY))
}

/** At the restart itself: with the connection down, or the host's layout stream that carries the restart, it would be lost. */
export function isCodexRestartHostAway(
  ptyId: string,
  tabId: string,
  worktreeId: string,
  statuses: RuntimeStatuses
): boolean {
  const environmentId = getRemoteRuntimePtyEnvironmentId(ptyId)
  if (!environmentId) {
    return false
  }
  return (
    isRuntimeHostKnownUnreachable(statuses.get(environmentId)?.snapshot) ||
    (isWebTerminalSurfaceTabId(tabId) && !isRemoteClientLayoutWorkspace(environmentId, worktreeId))
  )
}
