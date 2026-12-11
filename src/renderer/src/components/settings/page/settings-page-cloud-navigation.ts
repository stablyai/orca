import { useEffect } from 'react'
import { setSettingsActiveSection } from '../host-scope/settings-active-section'
import {
  resolveAccountBillingTarget,
  resolveCloudAgentSignInsTarget
} from '@/hooks/settings-navigation-orca-cloud-sections'
import type { SettingsNavTarget } from '../navigation/settings-navigation-types'

/** Publishes the open section to chrome outside the section content (the header's Host switcher). */
export function usePublishSettingsActiveSection(activeSectionId: string): void {
  useEffect(() => {
    setSettingsActiveSection(activeSectionId)
    return () => setSettingsActiveSection(null)
  }, [activeSectionId])
}

/** Where an old deep link lands in an Orca Cloud build: Plan & billing is part of Account + Billing,
 *  and Agent accounts' Orca Cloud part is Cloud agent sign-ins. */
export function resolveCloudSettingsNavigationTarget<
  T extends { pane: SettingsNavTarget; sectionId?: string }
>(target: T, cloudSettingsAvailable: boolean): T {
  return resolveCloudAgentSignInsTarget(
    resolveAccountBillingTarget(target, cloudSettingsAvailable),
    cloudSettingsAvailable
  )
}
