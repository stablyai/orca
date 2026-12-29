import type { AppUpdateCheckOutcome } from '../app-update/app-update-checker'
import {
  askApp,
  askAppFor,
  useAppSettings
} from '../mobile-web-shell/bridge/app-page/page-app-settings'
import type { AppUpdateFacts } from './app-update-facts'

const NOTHING_TO_CHECK: AppUpdateFacts = {
  canCheck: false,
  checking: false,
  lastCheckedAt: null,
  available: null
}

export const useAppUpdateFacts = (): AppUpdateFacts =>
  useAppSettings()?.appUpdate ?? NOTHING_TO_CHECK

export async function checkForAppUpdate(): Promise<AppUpdateCheckOutcome> {
  const outcome = await askAppFor({ action: 'check-update' }).catch(() => 'failed')
  return outcome === 'available' || outcome === 'up-to-date' ? outcome : 'failed'
}

export function openKnownAppUpdate(): Promise<boolean> {
  return askApp({ action: 'open-update' }).catch(() => false)
}
