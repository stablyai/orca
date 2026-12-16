import { getWorkspaceClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import {
  openOwnedHttpLink,
  type HttpLinkSourceOwner
} from '@/lib/browser/navigation/http-link-routing'
import { canOpenRemoteLinkInWorkspaceBrowser } from '@/lib/browser/workspace/workspace-browser-route-eligibility'
import type { AppState } from '@/store/types'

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
  if (sourceOwner.kind === 'unknown') {
    return
  }
  // The modifier is the person's request to skip Orca's own handling of the link (a connected Jira
  // issue opening in Tasks), so every route below carries it, including the system-browser fallbacks.
  const modifier = modifierHeld ? { modifierHeld: true } : {}
  if (destination === 'system' || !worktreeId) {
    openOwnedHttpLink(url, {
      worktreeId,
      sourceOwner,
      forceSystemBrowser: true,
      ...(destination === 'system' ? { explicitBrowser: true } : {}),
      ...modifier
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
      forceSystemBrowser: true,
      ...modifier
    })
    return
  }
  openOwnedHttpLink(url, {
    allowRemoteInApp: true,
    worktreeId,
    sourceOwner,
    ...modifier
  })
}
