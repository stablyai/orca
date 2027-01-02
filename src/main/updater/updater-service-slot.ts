import { createListenerSet } from '#shared/collections/listener-set'
import { loadSourceBuild } from '../local-builds/source-build'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'

export type RegisteredUpdaterService = {
  getUpdateStatus: () => UpdateStatus
  isQuittingForUpdate: () => boolean
  isNativeUpdateInstallUnderWay: () => boolean
  applyTeamPolicyBeforeQuit: () => void
  recordInstallOnQuit: () => Promise<void>
  applyAutomaticUpdatesSetting: (options?: { forceImmediate?: boolean }) => void
}

export const deferredMacQuitCancelled = createListenerSet()
export const updateInstallAborted = createListenerSet()

let registered: RegisteredUpdaterService | null = null
let startupUpdateInstallInProgress = false
let preSetupCheckingStatus = false

export function setPreSetupCheckingStatus(checking: boolean): void {
  preSetupCheckingStatus = checking
}

export function registerUpdaterService(service: RegisteredUpdaterService): void {
  registered = service
}

export function setStartupUpdateInstallInProgress(active: boolean): void {
  startupUpdateInstallInProgress = active
  if (!active) {
    updateInstallAborted.notify()
  }
}

export const loadUpdaterService = memoizeSuccessfulLoad(async () => {
  await loadSourceBuild()
  return import('./updater-service')
})

export function getLoadedUpdateStatus(): UpdateStatus {
  const status = registered ? registered.getUpdateStatus() : { state: 'idle' as const }
  return preSetupCheckingStatus && status.state === 'idle'
    ? { state: 'checking', userInitiated: true }
    : status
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

/** Only for a normal quit: an update restart leaves the restart marker instead. */
export async function recordInstallOnNormalQuit(): Promise<void> {
  if (!isQuittingForUpdate()) {
    await registered?.recordInstallOnQuit()
  }
}

export function applyAutomaticUpdatesSetting(options?: { forceImmediate?: boolean }): void {
  registered?.applyAutomaticUpdatesSetting(options)
}
