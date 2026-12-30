import type { AppState } from '@/store/types'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { getBrowserPageRemoteOwnerEnvironmentId } from '../../browser/ownership/remote-browser-tab-ownership'
import {
  isBrowserPageOfAnotherHost,
  type MirrorRowOwnershipState
} from '../identity/mirror-row-ownership'
import { isRemovedRuntimeEnvironmentId } from '@/store/host-catalog/removed-runtime-host-rows'

/** Pages owned only by removed/unlisted runtimes; local, unstamped, incoming and live peer pages stay. */
export function browserWorkspaceOwnedByRemovedEnvironment(
  state: MirrorRowOwnershipState & Partial<Pick<AppState, 'runtimeEnvironmentCatalogHydrated'>>,
  workspace: BrowserWorkspace,
  environmentId: string
): boolean {
  const pages = state.browserPagesByWorkspace[workspace.id] ?? []
  return (
    pages.length > 0 &&
    pages.every((page) => {
      const owner = getBrowserPageRemoteOwnerEnvironmentId(state, page)
      if (owner === null || owner === environmentId) {
        return false
      }
      if (isRemovedRuntimeEnvironmentId(owner, state.removedRuntimeEnvironmentIds)) {
        return true
      }
      // Why hydrated check: a failed paired-server read marks the catalog settled with an empty list.
      return (
        state.runtimeEnvironmentCatalogHydrated !== false &&
        !isBrowserPageOfAnotherHost(state, page, environmentId)
      )
    })
  )
}
