import type { BrowserSessionProfileChange } from '#shared/browser/workspaces/browser-workspace-types'
import type { BrowserClientProfileMetadata } from '#shared/browser/client-hosting/browser-client-profile-switch-protocol'
import { setBrowserHostClientProfileResolver } from '../runtime/browser-host/profiles/browser-host-client-profile-metadata'
import type { BrowserTabLiveRowFields } from '../browser/guest-lifecycle/manager/browser-tab-live-row-fields'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export type BrowserRowChanges = {
  profiles?: BrowserClientProfileMetadata[]
  profilesChanged?: BrowserSessionProfileChange
  pages: [string, BrowserTabLiveRowFields | null][]
  tabs: [string, BrowserTabLiveRowFields | null][]
  worktrees: string[]
  notifications: (string | undefined)[]
}

export function attachBackendBrowserRows(
  runtime: OrcaRuntimeService,
  pages: Map<string, BrowserTabLiveRowFields>
) {
  let profiles: BrowserClientProfileMetadata[] = []
  setBrowserHostClientProfileResolver((id) => profiles.find((profile) => profile.id === id))
  const tabs = new Map<string, BrowserTabLiveRowFields>()
  runtime.parts.browser.setBrowserTabLiveRowReader((tabId, pageId) => {
    const page = pageId && pages.get(pageId)
    return page || tabs.get(tabId) || { certificateFailure: null }
  })
  return (params: unknown) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the desktop browser manager sends this private message.
    const changes = params as BrowserRowChanges
    if (changes.profiles) {
      profiles = changes.profiles
      if (changes.profilesChanged) {
        runtime.parts.browser.notifyBrowserProfileClients(changes.profilesChanged)
      }
    }
    for (const [id, row] of changes.pages) {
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
    return null
  }
}
