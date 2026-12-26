import type {
  MobileSessionTabCloseOptions,
  MobileSessionTabCloseOutcome
} from '../../session-lifecycle/close/mobile-session-tab-close-outcome'
import type { Bot } from '#shared/bots/core/bot-record-schemas'
import type { PersonChatTabs } from './person-chat-tabs'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { holderOfTabList, personTabListOf } from './person-workspace-target'
import { findAddressedSessionTab } from '../layout/addressed-session-tab'

type CloseTab = (
  worktreeSelector: string,
  tabId: string,
  options: MobileSessionTabCloseOptions
) => Promise<MobileSessionTabCloseOutcome>

export type PersonTabListCloseHost = {
  getBots(): readonly Bot[]
  explicitWorktreeId(selector: string): string | null
  resolveWorkspace(selector: string): Promise<{ id: string }>
  hydrate(list: string): void
  getRows(list: string): RuntimeMobileSessionTabsSnapshot | undefined
  closeTeammateTab: PersonChatTabs['closeTeammateTab']
}

/** A teammate's own workspace closes its terminals, pages and files as a paired server does; a
 *  chat there, or a tab closed already, goes to its one owner. */
export async function closeInPersonTabList(
  host: PersonTabListCloseHost,
  [worktreeSelector, tabId, options]: Parameters<CloseTab>,
  closeTab: CloseTab
): ReturnType<CloseTab> {
  const named =
    host.explicitWorktreeId(worktreeSelector) ?? (await host.resolveWorkspace(worktreeSelector)).id
  const list = personTabListOf(host.getBots(), named, options.person)
  const { holder } = holderOfTabList(list)
  if (!holder) {
    return closeTab(worktreeSelector, tabId, options)
  }
  host.hydrate(list)
  const tab = findAddressedSessionTab(host.getRows(list)?.tabs, tabId)
  return !tab || tab.type === 'agent-session'
    ? host.closeTeammateTab(holder, named, tabId, options)
    : closeTab(`id:${list}`, tabId, options)
}
