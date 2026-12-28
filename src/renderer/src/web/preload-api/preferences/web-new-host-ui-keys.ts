import type { PreloadApi } from '../../../../../preload/api-types'

export type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]

/** Send new keys in separate writes because an older host rejects a whole write that has a key it does not know. */
export function sendNewHostUiKeysApart(
  updates: UIUpdates,
  send: (updates: UIUpdates) => Promise<unknown>
): Promise<unknown> {
  const { sidebarThreadsSizedWithoutProjects, rightSidebarWidthByProject, ...known } = updates
  if (
    sidebarThreadsSizedWithoutProjects === undefined &&
    rightSidebarWidthByProject === undefined
  ) {
    return send(updates)
  }
  const batches: UIUpdates[] = Object.keys(known).length ? [known] : []
  if (sidebarThreadsSizedWithoutProjects !== undefined) {
    batches.push({ sidebarThreadsSizedWithoutProjects })
  }
  if (rightSidebarWidthByProject !== undefined) {
    batches.push({ rightSidebarWidthByProject })
  }
  // Start every write now so a later batch cannot overtake part of this one.
  return batches.length === 1 ? send(updates) : Promise.all(batches.map((batch) => send(batch)))
}
