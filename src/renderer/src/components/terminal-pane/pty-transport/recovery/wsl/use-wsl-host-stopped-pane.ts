import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  failedUserStartDistro,
  paneShowsWslHostStoppedCard,
  selectStoppedWslDistro,
  selectUserStartingWslDistro
} from '@/runtime/hosts/wsl/wsl-host-stopped-status'
import { useWorkspaceRuntimeEnvironmentId } from '../../../../../lib/workspace/ownership/workspace-runtime-environment'
import { useWslHostUnavailableReason } from '../../../../../runtime/hosts/wsl/wsl-host-availability'

const statusKeys = ['wslHostStatuses'] as const

/**
 * Whether the active pane's raw error toast gives way to the stopped distro's Start or Starting card: only
 * where that card shows, so a pane on another server, or a host that cannot run, keeps its error.
 */
export function useWslHostStartCardReplacesPaneError(
  worktreeId: string | null | undefined,
  /** The active pane's server; null when it has none yet, undefined with no active pane. */
  activePaneEnvironmentId: string | null | undefined
): boolean {
  const ownerEnvironmentId = useWorkspaceRuntimeEnvironmentId(worktreeId)
  const stoppedWslDistro = useAppStoreFieldsWhen(
    Boolean(ownerEnvironmentId),
    statusKeys,
    (state) =>
      selectStoppedWslDistro(state, ownerEnvironmentId) ??
      selectUserStartingWslDistro(state, ownerEnvironmentId) ??
      failedUserStartDistro(
        ownerEnvironmentId ? state.wslHostStatuses[ownerEnvironmentId] : undefined
      ),
    null
  )
  // Why behind the stop: every surface subscribes, and most workspaces are not on a stopped host.
  const wslHostUnavailable =
    useWslHostUnavailableReason(stoppedWslDistro !== null ? worktreeId : null) !== null
  return (
    activePaneEnvironmentId !== undefined &&
    paneShowsWslHostStoppedCard({
      wslHostUnavailable,
      stoppedWslDistro,
      ownerEnvironmentId,
      paneEnvironmentId: activePaneEnvironmentId
    })
  )
}
