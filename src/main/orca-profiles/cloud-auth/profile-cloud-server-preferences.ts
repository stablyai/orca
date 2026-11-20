import type { CustomCloudServerSettings } from '../../../shared/settings/custom-cloud-server'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isDeviceManaged } from '../managed-policy/managed-policy-state'

let readCustomServer: () => CustomCloudServerSettings | undefined = () => undefined

export function installCloudServerSettingsReader(reader: typeof readCustomServer): void {
  readCustomServer = reader
}

// Packaged managed builds pin first-party endpoints, so a saved server is ignored there.
const pinnedToFirstParty = (): boolean =>
  hasAppEnvironment() && getAppEnvironment().isPackaged() && isDeviceManaged()

export function getSavedCloudServerSettings(): CustomCloudServerSettings | undefined {
  return pinnedToFirstParty() ? undefined : readCustomServer()
}

export function requiresExplicitCloudServiceUrl(override?: string | null): boolean {
  return getSavedCloudServerSettings()?.enabled === true && !override?.trim()
}
