import type { ScreenHeaderAction } from '../../components/nav-bar/ScreenHeader'
import type { MobileHomeController } from '../use-mobile-home-controller'
import type { HomeTabId } from './home-tabs'
import { MobileHomeAgentsTab } from './MobileHomeAgentsTab'
import { MobileHomeAutomationsTab } from './MobileHomeAutomationsTab'
import { MobileHomeBotsTab } from './MobileHomeBotsTab'
import { MobileHomeFeedTab } from './MobileHomeFeedTab'
import { MobileHomeUsageTab } from './MobileHomeUsageTab'

/** One Home tab's body, drawn the same under the drawn bar and the native one. */
export function MobileHomeTabContent(props: {
  id: HomeTabId
  home: MobileHomeController
  bottomInset: number
  /** The tab is showing; a hidden tab keeps its list but drops its bottom bar. */
  active: boolean
  /** What the Agents or Bots tab's bottom bar covers, for Home's toasts. */
  onBarHeightChange?: (tab: HomeTabId, height: number) => void
  /** The tab's creating action, when the header carries it instead of a floating button. */
  createAction?: ScreenHeaderAction
  onAutomationsHostChange: (hostId: string | null) => void
}) {
  const { home, bottomInset, active, onBarHeightChange } = props
  switch (props.id) {
    case 'feed':
      return (
        <MobileHomeFeedTab
          data={home.data}
          bottomInset={bottomInset}
          agentHandlers={home.agentHandlers}
          createAction={props.createAction}
          onSeeAllAgents={home.onSeeAllAgents}
          onOpenBot={home.openBot}
          onSeeAllBots={home.onSeeAllBots}
          onOpenHost={home.openHost}
          onOpenHostActions={home.openHostActions}
          onPairDesktop={home.pairDesktop}
          onPastePairingCode={home.pastePairingCode}
          onOpenTasks={home.openTasks}
          onOpenSettings={home.openSettings}
          active={active}
        />
      )
    case 'bots':
      return (
        <MobileHomeBotsTab
          data={home.data}
          bottomInset={bottomInset}
          active={active}
          onBarHeightChange={(height) => onBarHeightChange?.('bots', height)}
          onNewBot={home.onNewBot}
          onOpenBot={home.openBot}
        />
      )
    case 'agents':
      return (
        <MobileHomeAgentsTab
          data={home.data}
          handlers={home.agentHandlers}
          active={active}
          onBarHeightChange={(height) => onBarHeightChange?.('agents', height)}
          onNewWorkspace={home.newWorkspace}
        />
      )
    case 'usage':
      return (
        <MobileHomeUsageTab
          active={active}
          hosts={home.data.sortedHosts}
          connectedHosts={home.data.connectedHosts}
          hostStates={home.data.hostStates}
          accountsByHost={home.data.accountsByHost}
          stats={home.data.stats}
          bottomInset={bottomInset}
          onOpenAccounts={home.openMobileAccounts}
        />
      )
    case 'automations':
      return (
        <MobileHomeAutomationsTab
          active={active}
          hosts={home.data.sortedHosts}
          connectedHosts={home.data.connectedHosts}
          hostStates={home.data.hostStates}
          bottomInset={bottomInset}
          createAction={props.createAction}
          onOpenAutomations={(hostId) => home.openMobileAutomations(hostId)}
          onHostChange={props.onAutomationsHostChange}
        />
      )
  }
}
