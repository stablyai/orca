import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { getBrowserPageRemoteOwnerEnvironmentId } from '../../browser/ownership/remote-browser-tab-ownership'
import {
  isBrowserPageOfAnotherHost,
  type MirrorRowOwnershipState
} from '../identity/mirror-row-ownership'

/** Pages owned only by removed/unlisted runtimes; local, unstamped, incoming and live peer pages stay. */
export function browserWorkspaceOwnedByRemovedEnvironment(
  state: MirrorRowOwnershipState,
  workspace: BrowserWorkspace,
  environmentId: string
): boolean {
  const pages = state.browserPagesByWorkspace[workspace.id] ?? []
  return (
    pages.length > 0 &&
    pages.every((page) => {
      const owner = getBrowserPageRemoteOwnerEnvironmentId(state, page)
      return (
        owner !== null &&
        owner !== environmentId &&
        !isBrowserPageOfAnotherHost(state, page, environmentId)
      )
    })
  )
}
