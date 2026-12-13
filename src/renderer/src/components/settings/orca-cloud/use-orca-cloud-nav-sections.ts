// Orca Cloud's last say over the Settings nav, which needs the store and main: the account page is
// "Account & billing" only with billing to show, and Cloud environments leave the nav where projects
// carry their own Cloud setup (orca-cloud-environments-move.ts).
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  hasOrcaBillingAccount,
  labelAccountBilling
} from '@/hooks/settings-navigation-orca-cloud-sections'
import type { SettingsNavSection } from '../navigation/settings-navigation-types'
import { useOrcaCloudProjectsAvailable } from '../repository/project/orca-cloud/use-orca-cloud-project'
import { hideMovedCloudEnvironments } from './orca-cloud-environments-move'

export function useOrcaCloudNavSections(sections: SettingsNavSection[]): SettingsNavSection[] {
  const hasOrcaBilling = useAppStore(hasOrcaBillingAccount)
  const cloudProjectsAvailable = useOrcaCloudProjectsAvailable()
  return useMemo(
    () =>
      hideMovedCloudEnvironments(
        labelAccountBilling(sections, hasOrcaBilling),
        cloudProjectsAvailable
      ),
    [sections, hasOrcaBilling, cloudProjectsAvailable]
  )
}
