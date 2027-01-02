import type { PhoneAccountState } from '../account/phone-account'
import { usePhoneAccountState } from '../account/phone-account'
import {
  installedAppVersion,
  installedAppVersionLabel,
  useAppUpdateState
} from '../app-update/app-update-runtime'
import type { TailscaleState } from '../tailscale/tailscale-state'
import { useTailscaleState } from '../tailscale/use-tailscale'

export type SettingsAppFacts = {
  readonly tailscaleState: TailscaleState | undefined
  readonly account: PhoneAccountState
  readonly version: string | null
  /** With the native build number. */
  readonly versionLabel: string
  readonly updateAvailable: boolean
}

export function useSettingsAppFacts(): SettingsAppFacts {
  const account = usePhoneAccountState()
  const updateAvailable = Boolean(useAppUpdateState().available)
  return {
    account,
    tailscaleState: useTailscaleState(),
    version: installedAppVersion,
    versionLabel: installedAppVersionLabel,
    updateAvailable
  }
}
