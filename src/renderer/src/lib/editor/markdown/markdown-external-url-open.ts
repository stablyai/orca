import { getWorkspaceClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import {
  openOwnedHttpLink,
  type HttpLinkSourceOwner
} from '@/lib/browser/navigation/http-link-routing'
import {
  httpLinkActionDestinationsFor,
  httpLinkDirectClickDestination
} from '@/lib/browser/navigation/http-link-destinations'
import { canOpenRemoteLinkInWorkspaceBrowser } from '@/lib/browser/workspace/workspace-browser-route-eligibility'
import type { AppState } from '@/store/types'
import { isMailtoHref, openMailtoLink } from './markdown-mailto-link'

export function openMarkdownExternalUrl(
  url: string,
  {
    state,
    worktreeId,
    sourceOwner,
    destination,
    modifierHeld
  }: {
    state: AppState
    worktreeId: string | null
    sourceOwner: HttpLinkSourceOwner
    destination?: 'system'
    modifierHeld?: boolean
  }
): void {
  if (isMailtoHref(url)) {
    openMailtoLink(url)
    return
  }
  if (sourceOwner.kind === 'unknown') {
    return
  }
  if (destination === 'system' || !worktreeId) {
    openOwnedHttpLink(url, {
      worktreeId,
      sourceOwner,
      forceSystemBrowser: true
    })
    return
  }
  const canOpenOwnedBrowser =
    sourceOwner.kind === 'local'
      ? getWorkspaceClientCreationActionPolicy(state, worktreeId)['managed-browser'].state ===
        'enabled'
      : canOpenRemoteLinkInWorkspaceBrowser(state, worktreeId, sourceOwner)
  if (!canOpenOwnedBrowser) {
    openOwnedHttpLink(url, {
      worktreeId,
      sourceOwner,
      forceSystemBrowser: true
    })
    return
  }
  const clicked = httpLinkDirectClickDestination(
    httpLinkActionDestinationsFor(state.settings, sourceOwner, true, url, worktreeId),
    modifierHeld === true
  )
  openOwnedHttpLink(url, {
    allowRemoteInApp: true,
    worktreeId,
    sourceOwner,
    forceInApp: clicked === 'orca',
    forceSystemBrowser: clicked === 'system'
  })
}
