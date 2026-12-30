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
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import {
  RESTORED_BROWSER_CLIENT_HOST_ID,
  type RuntimeBrowserPlacement
} from '#shared/browser/client-hosting/runtime-browser-placement'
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
  const relayedWsl = Boolean(parseRelayedWslHostEnvironmentId(context.environmentId))
  const ownHostId = relayedWsl ? null : readBrowserClientHostId()
  for (const entry of context.mirroredBrowserTabs) {
    applyMirroredPage(context, draft, entry, ownHostId, relayedWsl)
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

/** Shared own-host / strict foreign-ID ownership predicate for mirrored and frame-drawn desktop handles. */
export function resolveClientHostedPageOwnership(
  handle: RemoteBrowserPageHandle | undefined,
  envId: string,
  remotePageId: string,
  placement: RuntimeBrowserPlacement | undefined,
  wsHostId: string | undefined,
  ownHostId?: string | null,
  relayedWsl = Boolean(parseRelayedWslHostEnvironmentId(envId))
): { placedHere: boolean; shouldReclaim: boolean } {
  const selfId = relayedWsl ? null : ownHostId !== undefined ? ownHostId : readBrowserClientHostId()
  const hostId = placement?.kind === 'client' ? placement.browserHostClientId : null
  const own = Boolean(selfId && hostId === selfId)
  // Never preserve or infer local ownership when placement carries an explicit foreign client ID.
  const foreign = Boolean(hostId && hostId !== selfId && hostId !== RESTORED_BROWSER_CLIENT_HOST_ID)
  const same =
    handle?.placedHere && handle.environmentId === envId && handle.remotePageId === remotePageId
  const local = !relayedWsl && !foreign && placement?.kind !== 'server'
  const placedHere = own || Boolean(local && (same || (selfId && wsHostId === selfId)))
  const first = !handle?.placement || handle.restoredFromSession === true
  const moved =
    own && (handle?.placement?.kind !== 'client' || handle.placement.browserHostClientId !== selfId)
  const restored =
    first &&
    selfId !== null &&
    hostId === RESTORED_BROWSER_CLIENT_HOST_ID &&
    (placedHere || !wsHostId || wsHostId === selfId)
  return { placedHere, shouldReclaim: !relayedWsl && ((first && own) || moved || restored) }
}

function applyMirroredPage(
  { environmentId, worktreeId }: BrowserRecordContext,
  { records, writable, setAudioFlag }: BrowserRecordDraft,
  entry: BrowserRecordContext['mirroredBrowserTabs'][number],
  ownHostId?: string | null,
  relayedWsl?: boolean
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
  const { placedHere, shouldReclaim } = resolveClientHostedPageOwnership(
    currentHandle,
    environmentId,
    remotePageId,
    placement,
    entry.workspace.clientHost?.browserHostClientId,
    ownHostId,
    relayedWsl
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
