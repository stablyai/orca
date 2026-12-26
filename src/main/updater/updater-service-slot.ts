import { createListenerSet } from '../../shared/collections/listener-set'
import type { UpdateStatus } from '../../shared/updater/update-status-types'
import { memoizeSuccessfulLoad } from '../../shared/concurrency/memoize-successful-load'

export type RegisteredUpdaterService = {
  getUpdateStatus: () => UpdateStatus
  isQuittingForUpdate: () => boolean
  isNativeUpdateInstallUnderWay: () => boolean
  applyTeamPolicyBeforeQuit: () => void
  applyAutomaticUpdatesSetting: () => void
}

export const deferredMacQuitCancelled = createListenerSet()

let registered: RegisteredUpdaterService | null = null
let startupUpdateInstallInProgress = false

export function registerUpdaterService(service: RegisteredUpdaterService): void {
  registered = service
}

export function setStartupUpdateInstallInProgress(active: boolean): void {
  startupUpdateInstallInProgress = active
}

export const loadUpdaterService = memoizeSuccessfulLoad(() => import('./updater-service'))

export function getLoadedUpdateStatus(): UpdateStatus {
  return registered ? registered.getUpdateStatus() : { state: 'idle' }
}

export function isQuittingForUpdate(): boolean {
  return startupUpdateInstallInProgress || (registered?.isQuittingForUpdate() ?? false)
}

export function isNativeUpdateInstallUnderWay(): boolean {
  return startupUpdateInstallInProgress || (registered?.isNativeUpdateInstallUnderWay() ?? false)
}

export function applyTeamPolicyBeforeQuit(): void {
  registered?.applyTeamPolicyBeforeQuit()
}

export function applyAutomaticUpdatesSetting(): void {
  registered?.applyAutomaticUpdatesSetting()
}
