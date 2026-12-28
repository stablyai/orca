import type { StatusBarUsageWindowOverridesWirePatch } from '#shared/status-bar/status-bar-usage-window-preference'
import type { PreloadApi } from '../../../../../preload/api-types'

export type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]
export type HostUiUpdatePayload = UIUpdates & {
  statusBarUsageWindowOverridesPatch?: StatusBarUsageWindowOverridesWirePatch
}

/** Sends the newest keys in their own writes: an older host rejects a whole write that has a key it does not know. */
export function sendNewHostUiKeysApart(
  updates: HostUiUpdatePayload,
  send: (updates: HostUiUpdatePayload) => Promise<unknown>
): Promise<unknown> {
  const { sidebarThreadsSizedWithoutProjects, statusBarUsageWindowOverridesPatch, ...known } =
    updates
  const hasKnown =
    Object.keys(known).length > 0 ||
    (sidebarThreadsSizedWithoutProjects === undefined &&
      statusBarUsageWindowOverridesPatch === undefined)
  const sends: Promise<unknown>[] = []
  if (hasKnown) {
    sends.push(send(known))
  }
  if (sidebarThreadsSizedWithoutProjects !== undefined) {
    sends.push(send({ sidebarThreadsSizedWithoutProjects }))
  }
  if (statusBarUsageWindowOverridesPatch !== undefined) {
    sends.push(send({ statusBarUsageWindowOverridesPatch }))
  }
  return sends.length === 1 ? sends[0] : Promise.all(sends)
}
