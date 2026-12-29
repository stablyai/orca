import type { WindowOwnershipService } from '../runtime/window-ownership/window-ownership'
import { appWindowList } from '../window/window-list/app-window-list-coordinator'
import { withMovedProjectsInSavedWindows } from './wsl-move-saved-windows'

/** Reopens the profile's saved windows on what they held, also where a WSL move took it since. */
export function beginSavedWindowRestore(
  windowOwnership: Pick<WindowOwnershipService, 'beginRestore'>,
  profileDirectory: string,
  userDataPath: string
): void {
  void windowOwnership.beginRestore(
    appWindowList
      .initialize(profileDirectory)
      .then((records) => withMovedProjectsInSavedWindows(records, userDataPath))
  )
}
