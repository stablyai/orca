import type { UpdateStatus } from '../../shared/updater/update-status-types'
import type * as UpdaterServiceModule from './updater-service'
import { memoizeSuccessfulLoad } from '../../shared/concurrency/memoize-successful-load'

export type RegisteredUpdaterService = {
  getUpdateStatus: () => UpdateStatus
  isQuittingForUpdate: () => boolean
  isNativeUpdateInstallUnderWay: () => boolean
  applyTeamPolicyBeforeQuit: () => void
  applyAutomaticUpdatesSetting: () => void
}

let registered: RegisteredUpdaterService | null = null

export function registerUpdaterService(service: RegisteredUpdaterService): void {
  registered = service
}

export const loadUpdaterService: () => Promise<typeof UpdaterServiceModule> = memoizeSuccessfulLoad(
  () => import('./updater-service')
)

export function getLoadedUpdateStatus(): UpdateStatus {
  return registered ? registered.getUpdateStatus() : { state: 'idle' }
}

export function isQuittingForUpdate(): boolean {
  return registered?.isQuittingForUpdate() ?? false
}

export function isNativeUpdateInstallUnderWay(): boolean {
  return registered?.isNativeUpdateInstallUnderWay() ?? false
}

export function applyTeamPolicyBeforeQuit(): void {
  registered?.applyTeamPolicyBeforeQuit()
}

export function applyAutomaticUpdatesSetting(): void {
  registered?.applyAutomaticUpdatesSetting()
}
