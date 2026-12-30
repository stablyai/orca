import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import type { applyTerminalRecordUpdates } from './apply-terminal-records'
import {
  preserveBrowserPageLoadingOwner,
  revokeBrowserPageLoadingOwner
} from '@/lib/browser/browser-page-loading-ownership'
import {
  browserCertificateFailureEqual,
  optionalRuntimeBrowserPlacementsEqual,
  sameBrowserPages
} from './state-equality-tabs'
import { writableWebSessionTabsRecord } from './state-equality-core'
import type { WebSessionTabsBatchContext, WebSessionTabsSyncState } from '../state'
import { RESTORED_BROWSER_CLIENT_HOST_ID } from '#shared/browser/client-hosting/runtime-browser-placement'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { reclaimBrowserClientHostForAdoptedPage } from '../../browser/client-hosting/restored-client-hosted-browser-host-attach'
import { markWebSessionBrowserPlacementAdopted } from '../../browser/placement/web-session-browser-placement'
import {
  forgetBrowserAgentPage,
  mirrorBrowserAgentPageActive
} from '@/lib/browser/agent-activity/browser-agent-activity-state'

type BrowserRecordContext = ReturnType<typeof applyTerminalRecordUpdates>

type BrowserRecordKey =
  | 'browserPagesByWorkspace'
  | 'remoteBrowserPageHandlesByPageId'
  | 'browserCertificateFailuresByPageId'
  | 'browserAudiblePageIds'
  | 'browserAudioMutedTabIds'

type BrowserRecordDraft = ReturnType<typeof draftBrowserRecords>

/** The browser records to publish; each is copied on its first write, unless the batch already owns a copy. */
function draftBrowserRecords(
  state: WebSessionTabsSyncState,
  batchContext: WebSessionTabsBatchContext | undefined
) {
  const records: Pick<WebSessionTabsSyncState, BrowserRecordKey> = {
    browserPagesByWorkspace: state.browserPagesByWorkspace,
    remoteBrowserPageHandlesByPageId: state.remoteBrowserPageHandlesByPageId,
    browserCertificateFailuresByPageId: state.browserCertificateFailuresByPageId,
    browserAudiblePageIds: state.browserAudiblePageIds,
    browserAudioMutedTabIds: state.browserAudioMutedTabIds
  }
  const writable = <K extends BrowserRecordKey>(key: K): (typeof records)[K] => {
    if (records[key] === state[key]) {
      records[key] = writableWebSessionTabsRecord(state, key, batchContext)
    }
    return records[key]
  }
  const setAudioFlag = (
    key: 'browserAudiblePageIds' | 'browserAudioMutedTabIds',
    id: string,
    on: boolean
  ): void => {
    if (Boolean(records[key][id]) === on) {
      return
    }
    if (on) {
      writable(key)[id] = true
    } else {
      delete writable(key)[id]
    }
  }
  return { records, writable, setAudioFlag }
}

export function applyBrowserRecordUpdates(context: BrowserRecordContext) {
  const draft = draftBrowserRecords(context.state, context.batchContext)
  if (context.removedBrowserWorkspaceIds.size > 0) {
    dropRemovedWorkspaces(context, draft)
  }
  for (const entry of context.mirroredBrowserTabs) {
    applyMirroredPage(context, draft, entry)
  }
  const { records } = draft
  return {
    ...context,
    nextBrowserPagesByWorkspace: records.browserPagesByWorkspace,
    nextRemoteBrowserPageHandlesByPageId: records.remoteBrowserPageHandlesByPageId,
    nextBrowserCertificateFailuresByPageId: records.browserCertificateFailuresByPageId,
    nextBrowserAudiblePageIds: records.browserAudiblePageIds,
    nextBrowserAudioMutedTabIds: records.browserAudioMutedTabIds
  }
}

function dropRemovedWorkspaces(
  {
    state,
    mirroredBrowserTabs,
    removedBrowserWorkspaceIds,
    retainedBrowserTabs,
    nextBrowserTabs
  }: BrowserRecordContext,
  { records, writable, setAudioFlag }: BrowserRecordDraft
): void {
  const keptWorkspaceIds = new Set(nextBrowserTabs?.map((tab) => tab.id) ?? [])
  const keptPageIds = new Set(mirroredBrowserTabs.map((entry) => entry.page.id))
  for (const workspace of retainedBrowserTabs) {
    for (const page of state.browserPagesByWorkspace[workspace.id] ?? []) {
      keptPageIds.add(page.id)
    }
  }
  for (const removedWorkspaceId of removedBrowserWorkspaceIds) {
    const pages = records.browserPagesByWorkspace[removedWorkspaceId]
    if (pages && !keptWorkspaceIds.has(removedWorkspaceId)) {
      delete writable('browserPagesByWorkspace')[removedWorkspaceId]
      setAudioFlag('browserAudioMutedTabIds', removedWorkspaceId, false)
    }
    for (const page of pages ?? []) {
      if (keptPageIds.has(page.id)) {
        continue
      }
      revokeBrowserPageLoadingOwner(page)
      forgetBrowserAgentPage(page.id)
      setAudioFlag('browserAudiblePageIds', page.id, false)
      if (records.browserCertificateFailuresByPageId[page.id]) {
        delete writable('browserCertificateFailuresByPageId')[page.id]
      }
      if (records.remoteBrowserPageHandlesByPageId[page.id]) {
        const handles = writable('remoteBrowserPageHandlesByPageId')
        annotateBrowserPageHandles(handles, [page.id])
        delete handles[page.id]
      }
    }
  }
}

function resolveMirroredPageOwnership(
  currentHandle: WebSessionTabsSyncState['remoteBrowserPageHandlesByPageId'][string] | undefined,
  environmentId: string,
  entry: BrowserRecordContext['mirroredBrowserTabs'][number]
): { placedHere: boolean; shouldReclaim: boolean } {
  const { remotePageId, placement } = entry
  const relayedWsl = Boolean(parseRelayedWslHostEnvironmentId(environmentId))
  const ownHostId = relayedWsl ? null : readBrowserClientHostId()
  const placementHostId = placement?.kind === 'client' ? placement.browserHostClientId : null
  const matchesOwnHost = Boolean(ownHostId && placementHostId === ownHostId)
  // Never infer ownership from historical placedHere when placement carries an explicit foreign client ID.
  const explicitForeignHost = Boolean(
    placementHostId &&
    placementHostId !== ownHostId &&
    placementHostId !== RESTORED_BROWSER_CLIENT_HOST_ID
  )
  const placedHere =
    matchesOwnHost ||
    (!relayedWsl &&
      !explicitForeignHost &&
      placement?.kind !== 'server' &&
      currentHandle?.placedHere === true &&
      currentHandle.environmentId === environmentId &&
      currentHandle.remotePageId === remotePageId)
  const firstAdoption =
    !currentHandle || !currentHandle.placement || currentHandle.restoredFromSession === true
  const transferredHere =
    matchesOwnHost &&
    (currentHandle?.placement?.kind !== 'client' ||
      currentHandle.placement.browserHostClientId !== ownHostId)
  const restoredHere =
    firstAdoption &&
    ownHostId !== null &&
    placementHostId === RESTORED_BROWSER_CLIENT_HOST_ID &&
    (placedHere ||
      !entry.workspace.clientHost?.browserHostClientId ||
      entry.workspace.clientHost.browserHostClientId === ownHostId)
  return {
    placedHere,
    shouldReclaim:
      !relayedWsl && ((firstAdoption && matchesOwnHost) || transferredHere || restoredHere)
  }
}

function applyMirroredPage(
  { environmentId, worktreeId }: BrowserRecordContext,
  { records, writable, setAudioFlag }: BrowserRecordDraft,
  entry: BrowserRecordContext['mirroredBrowserTabs'][number]
): void {
  const { page, previousPage, certificateFailure, sourceTab, remotePageId, placement } = entry
  if (previousPage) {
    if (entry.preservesLoading) {
      preserveBrowserPageLoadingOwner(previousPage, page)
    } else {
      revokeBrowserPageLoadingOwner(previousPage)
    }
  }
  if (!sameBrowserPages(records.browserPagesByWorkspace[page.workspaceId] ?? [], [page])) {
    writable('browserPagesByWorkspace')[page.workspaceId] = [page]
  }
  const currentHandle = records.remoteBrowserPageHandlesByPageId[page.id]
  const { placedHere, shouldReclaim } = resolveMirroredPageOwnership(
    currentHandle,
    environmentId,
    entry
  )
  if (!handleIsCurrent(currentHandle, environmentId, entry, placedHere)) {
    const { initializationPresentation, browserProfileId } = entry
    const handles = writable('remoteBrowserPageHandlesByPageId')
    annotateBrowserPageHandles(handles, [page.id])
    if (shouldReclaim) {
      reclaimBrowserClientHostForAdoptedPage(environmentId)
    }
    handles[page.id] = {
      environmentId,
      remotePageId,
      ...(placedHere ? { placedHere: true as const } : {}),
      ...(initializationPresentation ? { initializationPresentation } : {}),
      ...(browserProfileId ? { browserProfileId } : {}),
      ...(placement ? { placement } : {})
    }
  }
  markWebSessionBrowserPlacementAdopted({ environmentId, worktreeId, remotePageId })
  // Only a streamed page takes certificate and sound state from the host's row; it plays there.
  if (placement?.kind === 'client') {
    mirrorBrowserAgentPageActive(page.id, null, worktreeId, sourceTab.agentDrivingActivityId)
    return
  }
  if (
    !browserCertificateFailureEqual(
      records.browserCertificateFailuresByPageId[page.id],
      certificateFailure
    )
  ) {
    const failures = writable('browserCertificateFailuresByPageId')
    if (certificateFailure) {
      failures[page.id] = certificateFailure
    } else {
      delete failures[page.id]
    }
  }
  setAudioFlag('browserAudiblePageIds', page.id, entry.audible)
  setAudioFlag('browserAudioMutedTabIds', page.workspaceId, entry.audioMuted)
  const active = sourceTab.agentDriving === true
  mirrorBrowserAgentPageActive(page.id, active, worktreeId, sourceTab.agentDrivingActivityId)
}

function handleIsCurrent(
  handle: WebSessionTabsSyncState['remoteBrowserPageHandlesByPageId'][string] | undefined,
  environmentId: string,
  entry: BrowserRecordContext['mirroredBrowserTabs'][number],
  placedHere: boolean
): boolean {
  return (
    handle?.environmentId === environmentId &&
    handle.remotePageId === entry.remotePageId &&
    Boolean(handle.placedHere) === placedHere &&
    handle.browserProfileId === entry.browserProfileId &&
    handle.initializationPresentation === entry.initializationPresentation &&
    // A host snapshot is the adoption boundary for a staged handle.
    handle.staged !== true &&
    // Restored markers are spent when the host republishes the page.
    handle.restoredFromSession !== true &&
    optionalRuntimeBrowserPlacementsEqual(handle.placement, entry.placement)
  )
}
