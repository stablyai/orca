import { spacing } from '../../theme/mobile-theme'
import { HomeBrainSection } from '../more/HomeBrainSection'
import {
  HomeArtifactsSection,
  HomePluginsSection,
  HomeSkillsSection
} from '../more/HomeLibrarySections'
import type { MobileHomeData } from '../use-mobile-home-data'
import type { HomeMoreSectionId } from './home-tabs'
import { MobileHomeAutomationsTab } from './MobileHomeAutomationsTab'
import { MobileHomeMoreTab } from './MobileHomeMoreTab'
import { HomeTabBackContext } from './MobileHomeTabHeader'
import { MobileHomeUsageTab } from './MobileHomeUsageTab'

/** More: its list, or the section it opened with a back to the list. */
export function MobileHomeMorePane(props: {
  data: MobileHomeData
  section: HomeMoreSectionId | null
  active: boolean
  automationsBottomInset: number
  onOpenSection: (section: HomeMoreSectionId) => void
  onCloseSection: () => void
  onOpenAccounts: (hostId: string) => void
  onOpenAutomations: (hostId: string) => void
  onAutomationsHostChange: (hostId: string | null) => void
  onOpenTasks: (hostId: string) => void
  onOpenSettings: () => void
}) {
  const { data } = props
  const hosts = {
    hosts: data.sortedHosts,
    connectedHosts: data.connectedHosts,
    hostStates: data.hostStates,
    hostCatalog: data.hostCatalog,
    hostCatalogLoaded: data.hostCatalogLoaded,
    hostCatalogAuthoritative: data.hostCatalogAuthoritative
  }
  const firstConnectedHostId = data.connectedHosts[0]?.id
  const pane =
    props.section === 'usage' ? (
      <MobileHomeUsageTab
        {...hosts}
        active={props.active}
        accountsByHost={data.accountsByHost}
        stats={data.stats}
        bottomInset={spacing.xl}
        onOpenAccounts={props.onOpenAccounts}
      />
    ) : props.section === 'automations' ? (
      <MobileHomeAutomationsTab
        {...hosts}
        active={props.active}
        bottomInset={props.automationsBottomInset}
        onOpenAutomations={props.onOpenAutomations}
        onHostChange={props.onAutomationsHostChange}
      />
    ) : props.section === 'brain' ? (
      <HomeBrainSection {...hosts} active={props.active} bottomInset={spacing.xl} />
    ) : props.section === 'skills' ? (
      <HomeSkillsSection {...hosts} bottomInset={spacing.xl} />
    ) : props.section === 'plugins' ? (
      <HomePluginsSection {...hosts} bottomInset={spacing.xl} />
    ) : props.section === 'artifacts' ? (
      <HomeArtifactsSection {...hosts} bottomInset={spacing.xl} />
    ) : null
  if (pane) {
    return <HomeTabBackContext value={props.onCloseSection}>{pane}</HomeTabBackContext>
  }
  return (
    <MobileHomeMoreTab
      bottomInset={spacing.xl}
      onOpenSection={props.onOpenSection}
      onOpenTasks={firstConnectedHostId ? () => props.onOpenTasks(firstConnectedHostId) : undefined}
      onOpenSettings={props.onOpenSettings}
    />
  )
}
