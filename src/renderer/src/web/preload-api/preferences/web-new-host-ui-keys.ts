import type { PreloadApi } from '../../../../../preload/api-types'

export type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]

/** Sends each newest key in its own write: an older host rejects a whole write that has a key it does not know. */
export function sendNewHostUiKeysApart(
  updates: UIUpdates,
  send: (updates: UIUpdates) => Promise<unknown>
): Promise<unknown> {
  const {
    sidebarBotsHeightIsExact,
    sidebarThreadsSizedWithoutProjects,
    rightSidebarWidthByPanel,
    ...known
  } = updates
  const writes: UIUpdates[] = Object.keys(known).length === 0 ? [] : [known]
  if (sidebarBotsHeightIsExact !== undefined) {
    writes.push({ sidebarBotsHeightIsExact })
  }
  if (sidebarThreadsSizedWithoutProjects !== undefined) {
    writes.push({ sidebarThreadsSizedWithoutProjects })
  }
  if (rightSidebarWidthByPanel !== undefined) {
    writes.push({ rightSidebarWidthByPanel })
  }
  // All start now, so later writes cannot overtake them.
  return writes.length === 0 ? send(updates) : Promise.all(writes.map((write) => send(write)))
}
