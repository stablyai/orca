import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { BrowserExtensionApiError } from '../api-runtime/browser-extension-namespace-registry'
import { browserExtensionSourceProfileId } from '../profile-sessions/browser-extension-route-profiles'
import { assertBrowserExtensionProfilePresent } from '../profile-sessions/browser-extension-profile-presence'

export type BrowserExtensionTabTarget =
  | {
      kind: 'local'
      worktreeId: string | undefined
      profileId: string
      partition: string | undefined
      fallbackWorktreeId: string | undefined
    }
  | {
      kind: 'client-hosted'
      sourcePageId: string
      profileId: string
    }

export type BrowserExtensionRouteTabHostResolver = {
  recentWorktreeId: (profileId: string) => string | undefined
  resolveClientHostedSourcePageId: (
    profileId: string,
    preferredPageId?: string
  ) => string | undefined
}

/**
 * Picks the first live page belonging to `sess`, in priority order, so a route extension never
 * crosses into another server's partition or a local profile.
 */
export function resolveSessionSourcePageId<
  TSession,
  TGuest extends { isDestroyed(): boolean; session: TSession }
>(
  sess: TSession,
  candidatePageIds: Iterable<string | null | undefined>,
  resolveGuest: (pageId: string) => TGuest | null
): string | undefined {
  const seen = new Set<string>()
  for (const pageId of candidatePageIds) {
    if (!pageId || seen.has(pageId)) {
      continue
    }
    seen.add(pageId)
    const guest = resolveGuest(pageId)
    if (guest && !guest.isDestroyed() && guest.session === sess) {
      return pageId
    }
  }
  return undefined
}

/**
 * Where a tab an extension opens goes, so it lands in the extension's own session. A local
 * profile's opens in that profile; an SSH page's instance opens in its SSH workspace; a
 * This-device page's instance opens a client-hosted tab beside one of its own session's pages.
 */
export function browserExtensionTabTarget(
  profile: BrowserSessionProfile,
  placement: { worktreeId?: string; sourcePageId?: string },
  resolver: BrowserExtensionRouteTabHostResolver
): BrowserExtensionTabTarget {
  // After the window wait: a profile deleted meanwhile would mount the tab in a retired partition.
  assertBrowserExtensionProfilePresent(profile.id)
  const sourceProfileId = browserExtensionSourceProfileId(profile.id)
  const fallbackWorktreeId = resolver.recentWorktreeId(profile.id)
  if (sourceProfileId === profile.id) {
    return {
      kind: 'local',
      worktreeId: placement.worktreeId,
      profileId: profile.id,
      partition: profile.partition,
      fallbackWorktreeId
    }
  }
  // An agent's placement names its own page's workspace; otherwise the one this session's pages are in.
  const worktreeId = placement.worktreeId ?? fallbackWorktreeId
  if (worktreeId) {
    return {
      kind: 'local',
      worktreeId,
      profileId: sourceProfileId,
      partition: undefined,
      fallbackWorktreeId
    }
  }
  const sourcePageId = resolver.resolveClientHostedSourcePageId(profile.id, placement.sourcePageId)
  if (sourcePageId) {
    return { kind: 'client-hosted', sourcePageId, profileId: sourceProfileId }
  }
  throw new BrowserExtensionApiError(
    'No open tab in this remote browser session to open a tab beside'
  )
}
