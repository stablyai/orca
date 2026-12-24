import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { BrowserPageCreationPlacement } from '../../../../shared/browser/client-hosting/browser-client-host-placement'
import type { BrowserTabSplitDirection } from '../../../../shared/browser/workspaces/browser-tab-split-direction'

export type BrowserTabCreateRequest = {
  url?: string
  worktree?: string
  page?: string
  profileId?: string
  waitForRegistration?: boolean
  activate?: boolean
  navigation?: RuntimeNavigationTarget
  targetGroupId?: string
  placement?: BrowserPageCreationPlacement
  split?: BrowserTabSplitDirection
  splitFromTabId?: string
  /** Layout owner: the server tab the new tab follows in its group. */
  afterTabId?: string
  /** Layout owner: an existing tab the page joins instead of opening a new tab. */
  browserTabId?: string
}

export type BrowserTabCreateCaller = {
  pairedDeviceId?: string
  clientKind?: 'mobile' | 'runtime'
  selectsHostList?: boolean
  agent?: true
  opensPageLink?: boolean
  /** Only screens showing this terminal tab follow the new tab; the rest just list it. */
  followsFromTabId?: string
  /** The tab the call came from: a new tab in its pane joins its folder. */
  openedFromTabId?: string
  httpReferrer?: Electron.Referrer
  signal?: AbortSignal
}
