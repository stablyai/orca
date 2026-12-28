import type { PreloadApi } from '../../../../../preload/api-types'

export type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]

/** Sends the newest key in its own write: an older host rejects a whole write that has a key it does not know. */
export function sendNewHostUiKeysApart(
  updates: UIUpdates,
  send: (updates: UIUpdates) => Promise<unknown>
): Promise<unknown> {
  const { sidebarThreadsSizedWithoutProjects, ...known } = updates
  if (sidebarThreadsSizedWithoutProjects === undefined || Object.keys(known).length === 0) {
    return send(updates)
  }
  // Both start now, so later writes cannot overtake the second one.
  return Promise.all([send(known), send({ sidebarThreadsSizedWithoutProjects })])
}
