import {
  isBrowserSitePermissionKey,
  isValidBrowserSitePermissionDecision,
  type BrowserSitePermissionDecision,
  type BrowserSitePermissionEntry,
  type BrowserSitePermissionKey
} from '#shared/browser/site-settings/browser-site-permission'
import { createBrowserProfileSiteStore } from '../browser-profile-site-store'

export const BROWSER_SITE_PERMISSIONS_FILE_NAME = 'browser-site-permissions.json'

type SiteDecisions = BrowserSitePermissionEntry['decisions']

function parseSiteDecisions(value: unknown): SiteDecisions | null {
  const decisions: SiteDecisions = {}
  if (value && typeof value === 'object') {
    for (const [permission, decision] of Object.entries(value)) {
      if (
        isBrowserSitePermissionKey(permission) &&
        isValidBrowserSitePermissionDecision(permission, decision)
      ) {
        decisions[permission] = decision
      }
    }
  }
  return Object.keys(decisions).length > 0 ? decisions : null
}

const store = createBrowserProfileSiteStore({
  fileName: BROWSER_SITE_PERMISSIONS_FILE_NAME,
  description: 'site permissions',
  parseEntry: parseSiteDecisions
})

export function configureBrowserSitePermissionStore(profileDirectory: string): void {
  store.configure(profileDirectory)
}

export function getBrowserSitePermissionDecision(
  profileId: string,
  origin: string,
  permission: BrowserSitePermissionKey
): BrowserSitePermissionDecision | undefined {
  return store.get(profileId, origin)?.[permission]
}

/** Null forgets the answer, so the site is asked again. */
export function setBrowserSitePermissionDecisions(
  profileId: string,
  origin: string,
  permissions: readonly BrowserSitePermissionKey[],
  decision: BrowserSitePermissionDecision | null
): void {
  store.update(profileId, origin, (current) => {
    // Coalesced prompts settle once per waiting request; skip the durable write when nothing changes.
    if (permissions.every((permission) => (current?.[permission] ?? null) === decision)) {
      return current ?? null
    }
    const decisions = { ...current }
    for (const permission of permissions) {
      if (decision) {
        decisions[permission] = decision
      } else {
        delete decisions[permission]
      }
    }
    return Object.keys(decisions).length > 0 ? decisions : null
  })
}

/** False while an answer applies but is only in memory. */
export function browserSitePermissionsSaved(): boolean {
  return store.isSaved()
}

export function listBrowserSitePermissions(profileId: string): BrowserSitePermissionEntry[] {
  return store.list(profileId).map(([origin, decisions]) => ({ origin, decisions }))
}

export function forgetBrowserSitePermissions(profileId: string): void {
  store.forget(profileId)
}
