import {
  appUpdateChecker,
  canCheckForAppUpdates,
  openAppUpdate,
  useAppUpdateState
} from '../app-update/app-update-runtime'
import type { AppUpdateCheckOutcome } from '../app-update/app-update-checker'

export type AppUpdateFacts = {
  readonly canCheck: boolean
  readonly checking: boolean
  readonly lastCheckedAt: number | null
  /** The newer version, if one is out. */
  readonly available: string | null
}

export function useAppUpdateFacts(): AppUpdateFacts {
  const { available, checking, lastCheckedAt } = useAppUpdateState()
  return {
    canCheck: canCheckForAppUpdates,
    checking,
    lastCheckedAt,
    available: available?.version ?? null
  }
}

export const checkForAppUpdate = (): Promise<AppUpdateCheckOutcome> => appUpdateChecker.checkNow()

export function openKnownAppUpdate(): Promise<boolean> {
  const { available } = appUpdateChecker.getSnapshot()
  return available ? openAppUpdate(available.url) : Promise.resolve(false)
}
