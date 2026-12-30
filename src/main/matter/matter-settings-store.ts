/** Local patch (item 188): host-side read/write of Matter settings (token stays in protected storage). */
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { normalizeMatterBaseUrl } from '#shared/matter/matter-issue-url'

export type MatterSettingsReader = {
  getSettings?: () => Partial<
    Pick<GlobalSettings, 'matterBaseUrl' | 'matterToken'> & {
      activeRuntimeEnvironmentId?: string | null
    }
  >
  updateSettings?: (
    updates: Partial<GlobalSettings>,
    options?: { notifyListeners?: boolean; originWebContentsId?: number }
  ) => unknown
}

export function writeMatterSettings(
  store: MatterSettingsReader | null | undefined,
  updates: { matterBaseUrl?: string | null; matterToken?: string | null }
): boolean {
  if (!store?.updateSettings) {
    return false
  }
  const patch: Partial<GlobalSettings> = {}
  if (updates.matterBaseUrl !== undefined) {
    patch.matterBaseUrl = normalizeMatterBaseUrl(updates.matterBaseUrl) ?? ''
  }
  if (updates.matterToken !== undefined) {
    patch.matterToken = typeof updates.matterToken === 'string' ? updates.matterToken : ''
  }
  if (Object.keys(patch).length === 0) {
    return false
  }
  store.updateSettings(patch, { notifyListeners: true })
  return true
}
