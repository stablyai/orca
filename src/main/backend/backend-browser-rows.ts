import type { BrowserSessionProfileChange } from '#shared/browser/workspaces/browser-workspace-types'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
import type { ServerPagePopupPresentation } from '../browser/guest-lifecycle/popups/browser-popup-ownership'
import type { BrowserRowBridge } from '../runtime/browser/runtime-browser-contract'
import type { BrowserClientProfileMetadata } from '#shared/browser/client-hosting/browser-client-profile-switch-protocol'
import { setBrowserHostClientProfileResolver } from '../runtime/browser-host/profiles/browser-host-client-profile-metadata'
import type { BrowserTabLiveRowFields } from '../browser/guest-lifecycle/manager/browser-tab-live-row-fields'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type PopupRow = {
  popup: BrowserTabInfo
  worktreeId: string
  webContentsId: number
  navigation: ReturnType<BrowserRowBridge['getPageNavigationState']>
  favicon: ReturnType<BrowserRowBridge['getRemoteTabFaviconUrl']>
  fields: ReturnType<BrowserRowBridge['getPageRowFields']>
}
export type BrowserPageRow = BrowserTabLiveRowFields | PopupRow

export type BrowserRowChanges = {
  presentations?: ServerPagePopupPresentation[]
  profiles?: BrowserClientProfileMetadata[]
  profilesChanged?: BrowserSessionProfileChange
  pages: [string, BrowserPageRow | null][]
  tabs: [string, BrowserTabLiveRowFields | null][]
  worktrees: string[]
  notifications: (string | undefined)[]
}

export function attachBackendBrowserRows(
  runtime: OrcaRuntimeService,
  pages: Map<string, BrowserPageRow>
) {
  let profiles: BrowserClientProfileMetadata[] = []
  setBrowserHostClientProfileResolver((id) => profiles.find((profile) => profile.id === id))
  const tabs = new Map<string, BrowserTabLiveRowFields>()
  const popupRows = new Map<string, PopupRow>()
  function* popups(worktreeId?: string) {
    for (const row of popupRows.values()) {
      if (worktreeId === undefined || row.worktreeId === worktreeId) {
        yield row
      }
    }
  }
  runtime.parts.browser.setBrowserTabLiveRowReader(
    (tabId, pageId) => {
      const page = pageId && pages.get(pageId)
      return page && !('popup' in page) ? page : (tabs.get(tabId) ?? { certificateFailure: null })
    },
    {
      isListedServerPopupPage: (id) => popupRows.has(id),
      hasListedServerPopupPages: (id) => !popups(id).next().done,
      tabList: (id) => ({ tabs: Array.from(popups(id), (row) => row.popup) }),
      tabWorktreeIds: () => Array.from(popups(), (row) => row.worktreeId),
      getRegisteredTabs: (id) =>
        new Map(
          Array.from(popups(id), (row) => [row.popup.browserPageId, row.webContentsId] as const)
        ),
      getPageNavigationState: (id) => popupRows.get(id)?.navigation ?? null,
      getRemoteTabFaviconUrl: (id) => popupRows.get(id)?.favicon ?? null,
      getPageRowFields: (id) => popupRows.get(id)?.fields ?? {},
      closePopupPage: async (page) => {
        const row = popupRows.get(page)
        if (!row) {
          return false
        }
        return (
          await runtime.parts.browser.browserTabClose({ page, worktree: `id:${row.worktreeId}` })
        ).closed
      }
    }
  )
  return async (params: unknown) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the desktop browser manager sends this private message.
    const changes = params as BrowserRowChanges
    if (changes.profiles) {
      profiles = changes.profiles
      if (changes.profilesChanged) {
        runtime.parts.browser.notifyBrowserProfileClients(changes.profilesChanged)
      }
    }
    for (const [id, row] of changes.pages) {
      if (row && 'popup' in row) {
        popupRows.set(id, row)
      } else {
        popupRows.delete(id)
      }
      if (row) {
        pages.set(id, row)
      } else {
        pages.delete(id)
      }
    }
    for (const [id, row] of changes.tabs) {
      if (row) {
        tabs.set(id, row)
      } else {
        tabs.delete(id)
      }
    }
    for (const id of changes.worktrees) {
      runtime.parts.browser.windowBrowserPageChanged(id)
    }
    for (const id of changes.notifications) {
      runtime.parts.tabs.notifyMobileSessionTabsChanged(id)
    }
    for (const present of changes.presentations ?? []) {
      if (popupRows.get(present.browserPageId)?.worktreeId === present.worktreeId) {
        await runtime.parts.browser.showServerPagePopupToClient(present)
      }
    }
    return null
  }
}
