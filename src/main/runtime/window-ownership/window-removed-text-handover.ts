import { randomUUID } from 'node:crypto'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { wasRemovedWithoutAskingAboutText } from '../../workspaces/removal/workspaces-removed-in-orca'
import { workspacesOfClaims } from './window-ownership-close-release'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

/** A window that closes with its removed workspace would take its unsaved text, and the notice of it, along. */
export async function handOverTextsOfClosingWindows(
  state: WindowOwnershipState,
  { windows }: Pick<WindowOwnershipPorts, 'windows'>,
  closingKeys: readonly string[],
  timeoutMs: number
): Promise<void> {
  const requests = closingKeys.flatMap((windowKey) => {
    const workspaces = workspacesOfClaims(state.claimsByWindow.get(windowKey) ?? []).filter(
      (ws) => {
        const hostId = getExecutionHostIdFromWorktreeHostIdentity(ws)
        return hostId && wasRemovedWithoutAskingAboutText(hostId, getWorktreeIdFromHostIdentity(ws))
      }
    )
    return workspaces.length > 0 && windows.isLive(windowKey) ? [{ windowKey, workspaces }] : []
  })
  if (requests.length === 0) {
    return
  }
  const unsavedTextTo = [MAIN_WINDOW_KEY, ...windows.listRegisteredWindowKeys()].find(
    (key) => windows.isLive(key) && !closingKeys.includes(key) && !state.closingWindows.has(key)
  )
  if (unsavedTextTo === undefined) {
    return
  }
  await Promise.allSettled(
    requests.map(({ windowKey, workspaces }) =>
      windows.requestRelease(
        windowKey,
        { transferId: randomUUID(), workspaces, unsavedTextTo },
        timeoutMs
      )
    )
  )
}
