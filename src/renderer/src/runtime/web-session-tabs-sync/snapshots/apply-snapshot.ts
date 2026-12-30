import { agentSenderPublicationPatch } from '../../native-chat/agent-senders/agent-sender-publication-patch'
import { isWebSessionTabsWorktreeRemovalFrame } from '../tracking/session-tabs-inventory-absence'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '../../native-chat/local-sessions/local-structured-session-owner'
import type {
  WebSessionTabsBatchContext,
  WebSessionTabsSnapshotApplyOptions,
  WebSessionTabsSyncState
} from '../state'
import { prepareWebSessionTabsSnapshotBase } from './apply-preparation-base'
import { prepareWebSessionTabsSnapshotBrowser } from './apply-preparation-browser'
import { prepareWebSessionTabsSnapshotUnified } from './apply-preparation-unified'
import { prepareWebSessionTabsSnapshotGroups } from './apply-preparation-groups'
import { applyTerminalRecordUpdates } from './apply-terminal-records'
import { applyBrowserRecordUpdates } from './apply-browser-records'
import { applyWorktreeRecordUpdates } from './apply-worktree-records'
import { applyActiveStateUpdates } from './apply-active-state'
import { buildWebSessionTabsFinalPatch } from './apply-final-patch'
import { scopeSessionTabsFrame } from './paired-desktop-browser-frame'
import { isFrameDrawnServerWorkspace } from '../frame-drawn/frame-drawn-server-workspace-set'
import { buildFrameDrawnWorkspaceStatusPatch } from '../frame-drawn/frame-drawn-workspace-status-patch'
import { indexMirroredTerminalTabs } from '../terminal-handles/mirrored-terminal-tab-index'

function mergeIdentityPatch(
  state: WebSessionTabsSyncState,
  patch: WebSessionTabsSyncState | Partial<WebSessionTabsSyncState>,
  identityPatch: Partial<Pick<WebSessionTabsSyncState, 'agentSenderPublicationsByHost'>>,
  isRemoteBatch: boolean
): WebSessionTabsSyncState | Partial<WebSessionTabsSyncState> {
  if (!identityPatch.agentSenderPublicationsByHost) {
    return patch
  }
  return isRemoteBatch && patch === state ? identityPatch : { ...patch, ...identityPatch }
}

export function applyWebSessionTabsSnapshotWithContext(
  state: WebSessionTabsSyncState,
  receivedSnapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  now = Date.now(),
  batchContext?: WebSessionTabsBatchContext,
  receivedOptions?: WebSessionTabsSnapshotApplyOptions
): WebSessionTabsSyncState | Partial<WebSessionTabsSyncState> {
  const {
    snapshot: rawSnapshot,
    options,
    isPairedDesktopFrame
  } = scopeSessionTabsFrame(receivedSnapshot, environmentId, receivedOptions)
  // Why: the floating panel is this machine's own, so only its local chat inventory may write it.
  const isLocalChatInventory =
    environmentId === LOCAL_STRUCTURED_SESSION_OWNER && options?.contentScope === 'agent-session'
  if (rawSnapshot.worktree === FLOATING_TERMINAL_WORKTREE_ID && !isLocalChatInventory) {
    return state
  }
  // Received sender scopes were applied at receipt; a removal is no sender revision, so it drops
  // that worktree's scope only once the tab gates accept the frame that says so.
  const identityPatch = isWebSessionTabsWorktreeRemovalFrame(rawSnapshot)
    ? agentSenderPublicationPatch(
        { agentSenderPublicationsByHost: state.agentSenderPublicationsByHost ?? {} },
        environmentId === LOCAL_STRUCTURED_SESSION_OWNER ? 'local' : `runtime:${environmentId}`,
        rawSnapshot.worktree,
        undefined,
        true
      )
    : {}
  const worktreeId = rawSnapshot.worktree
  // Every mirror write (single, batch, operations) passes here.
  const previousSnapshotTabIds =
    options?.contentScope !== 'agent-session'
      ? indexMirroredTerminalTabs(environmentId, rawSnapshot)
      : null
  const frameDrawnPreviousTabIds =
    previousSnapshotTabIds &&
    !isPairedDesktopFrame &&
    isFrameDrawnServerWorkspace(environmentId, worktreeId)
      ? previousSnapshotTabIds
      : null
  const isRemoteBatch = Boolean(batchContext) && environmentId !== LOCAL_STRUCTURED_SESSION_OWNER
  if (frameDrawnPreviousTabIds) {
    // Server frames own tabs/IDs/focus and writes use server IDs; skip mirror intent ledgers for these workspaces.
    const patch = buildFrameDrawnWorkspaceStatusPatch(
      state,
      rawSnapshot,
      environmentId,
      worktreeId,
      frameDrawnPreviousTabIds,
      now,
      batchContext
    )
    return mergeIdentityPatch(state, patch, identityPatch, isRemoteBatch)
  }
  // Interim: from here on only for a server without `layout.remoteClient.v1`, until a
  // server cutoff retires the mirror's tab ids, close and focus intents.
  const base = prepareWebSessionTabsSnapshotBase(
    state,
    rawSnapshot,
    environmentId,
    worktreeId,
    now,
    batchContext,
    options
  )
  const browser = prepareWebSessionTabsSnapshotBrowser(base)
  const unified = prepareWebSessionTabsSnapshotUnified(browser)
  const groups = prepareWebSessionTabsSnapshotGroups(unified)
  const terminalRecords = applyTerminalRecordUpdates(groups)
  const browserRecords = applyBrowserRecordUpdates(terminalRecords)
  const worktreeRecords = applyWorktreeRecordUpdates(browserRecords)
  const activeState = applyActiveStateUpdates(worktreeRecords)
  const patch = buildWebSessionTabsFinalPatch(activeState)
  return mergeIdentityPatch(state, patch, identityPatch, isRemoteBatch)
}

/** Reconcile close, focus, handoff and host-tab-id ledgers for a frame-drawn workspace whose store patch is dropped. */
export function syncDrawnWebSessionTabsSnapshotLedgers(
  state: WebSessionTabsSyncState,
  rawSnapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  now = Date.now(),
  options?: WebSessionTabsSnapshotApplyOptions
): void {
  const isLocalChatInventory =
    environmentId === LOCAL_STRUCTURED_SESSION_OWNER && options?.contentScope === 'agent-session'
  if (rawSnapshot.worktree === FLOATING_TERMINAL_WORKTREE_ID && !isLocalChatInventory) {
    return
  }
  const worktreeId = rawSnapshot.worktree
  const previousSnapshotTabIds =
    options?.contentScope !== 'agent-session'
      ? indexMirroredTerminalTabs(environmentId, rawSnapshot)
      : null
  if (previousSnapshotTabIds && isFrameDrawnServerWorkspace(environmentId, worktreeId)) {
    return
  }
  const base = prepareWebSessionTabsSnapshotBase(
    state,
    rawSnapshot,
    environmentId,
    worktreeId,
    now,
    undefined,
    options
  )
  const browser = prepareWebSessionTabsSnapshotBrowser(base)
  prepareWebSessionTabsSnapshotUnified(browser)
}
