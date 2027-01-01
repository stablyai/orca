import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

/** The settings slice RuntimeStore.getSettings adds to its listed fields: the server's own
 *  Settings > Perforce (p4 path, client, defaults for clients). */
export type RuntimeStoreSettingsSlices = Partial<Pick<GlobalSettings, 'perforce'>>
