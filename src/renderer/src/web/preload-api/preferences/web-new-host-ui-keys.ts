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
  // A rejected new key must not release a later write while the compatible part is still pending.
  return Promise.allSettled([send(known), send({ sidebarThreadsSizedWithoutProjects })]).then(
    (results) =>
      results.map((result) => {
        if (result.status === 'rejected') {
          throw result.reason
        }
        return result.value
      })
  )
}
