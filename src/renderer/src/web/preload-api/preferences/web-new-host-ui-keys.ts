import type { PreloadApi } from '../../../../../preload/api-types'

export type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]

/** Sends the newest key in its own write: an older host rejects a whole write that has a key it does not know. */
export function sendNewHostUiKeysApart<T>(
  updates: UIUpdates,
  send: (updates: UIUpdates) => Promise<T>
): Promise<T> {
  const { sidebarThreadsSizedWithoutProjects, ...known } = updates
  if (sidebarThreadsSizedWithoutProjects === undefined || Object.keys(known).length === 0) {
    return send(updates)
  }
  // Both start now, so later writes cannot overtake the second one.
  return Promise.all([send(known), send({ sidebarThreadsSizedWithoutProjects })]).then(
    ([knownReply]) => knownReply
  )
}
