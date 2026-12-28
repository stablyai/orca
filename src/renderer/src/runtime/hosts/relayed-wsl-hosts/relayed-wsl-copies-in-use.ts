import { useMemo, useSyncExternalStore } from 'react'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { getBrowserPageRemoteOwnerEnvironmentId } from '@/runtime/browser/ownership/remote-browser-tab-ownership'
import { subscribeWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { useAppStore } from '@/store'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  withoutRelayedWslCopies,
  type RelayedWslCopies
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import { subscribeRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { directHostByRelayedWslHost, type DirectHosts } from './relayed-wsl-direct-hosts'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { TabContentType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { WindowOwnershipLookup } from '../../../../../shared/window-ownership/window-ownership-lookup'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'

/** Everything identitiesInUse reads; only worktreesByRepo is read conditionally. */
const SEAM_IN_USE_FIELDS = [
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'openFiles',
  'editorDrafts',
  'unifiedTabsByWorktree',
  'browserTabsByWorktree',
  'browserPagesByWorkspace',
  'remoteBrowserPageHandlesByPageId'
] as const

let latest: { inputs: readonly unknown[]; copies: RelayedWslCopies } | null = null

const MIRRORED_TAB_KINDS: ReadonlySet<TabContentType> = new Set([
  'terminal',
  'agent-session',
  'browser',
  'editor',
  'diff'
])

/** Whether a page opened through the relay is one its server has not published yet. */
function isUnpublishedPage(state: AppState, page: BrowserPage): boolean {
  const handle = state.remoteBrowserPageHandlesByPageId[page.id]
  return handle ? handle.staged === true : !page.remoteBrowserPageId
}

/** Workspaces only the relayed row reaches: the active one, those another window holds, and any with
 *  something opened through the relay that lives in this client. The server's own tabs don't count:
 *  the direct row shows them too, and their stamp names whichever route's frame came last. */
function identitiesInUse(
  state: AppState,
  ownership: WindowOwnershipLookup,
  relayedHosts: DirectHosts
): ReadonlySet<string> {
  const inUse = new Set<string>()
  const add = (hostId: ExecutionHostId | null | undefined, workspaceId: string): void => {
    if (hostId && relayedHosts.has(hostId)) {
      inUse.add(composeWorktreeHostIdentity(hostId, workspaceId))
    }
  }
  if (state.activeWorktreeId) {
    add(state.activeWorkspaceExecutionHostId, state.activeWorktreeId)
  }
  for (const file of state.openFiles) {
    if (
      !file.mirroredFromRuntimeSession ||
      (file.isDirty && state.editorDrafts[file.id] !== undefined)
    ) {
      add(getOpenFileExecutionHostId(file), file.worktreeId)
    }
  }
  for (const tab of ownWorkspaceValues(state.unifiedTabsByWorktree).flat()) {
    if (!MIRRORED_TAB_KINDS.has(tab.contentType)) {
      add(tab.executionHostId, tab.worktreeId)
    }
  }
  for (const workspace of ownWorkspaceValues(state.browserTabsByWorktree).flat()) {
    for (const page of state.browserPagesByWorkspace[workspace.id] ?? []) {
      const environmentId = getBrowserPageRemoteOwnerEnvironmentId(state, page)
      if (environmentId && isUnpublishedPage(state, page)) {
        add(toRuntimeExecutionHostId(environmentId), workspace.worktreeId)
      }
    }
  }
  for (const identity of Object.keys(ownership.snapshot.ownerByWorkspace)) {
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(identity)
    if (hostId && relayedHosts.has(hostId)) {
      inUse.add(identity)
    }
  }
  const worktreesByRepo = selectWorktreesByRepo(state)
  for (const { claims } of ownership.snapshot.claims) {
    for (const claim of claims) {
      if (claim.kind === 'project' && relayedHosts.has(claim.hostId)) {
        for (const worktree of worktreesByRepo[claim.repoId] ?? []) {
          if (worktree.hostId === claim.hostId) {
            add(claim.hostId, worktree.id)
          }
        }
      }
    }
  }
  return inUse
}

/** What lists need to show a server reached both directly and through its machine once; undefined
 *  while no relayed WSL host has a live direct copy. */
export function readRelayedWslCopies(
  state: AppState,
  statuses: RuntimeStatuses
): RelayedWslCopies | undefined {
  const directHostByRelayedHost = directHostByRelayedWslHost(state, statuses)
  if (directHostByRelayedHost.size === 0) {
    return undefined
  }
  const ownership = getWindowOwnershipIndex()
  const inputs = [
    directHostByRelayedHost,
    ownership,
    ...SEAM_IN_USE_FIELDS.map((field) => state[field]),
    ownership.ownerByProject.size > 0 ? selectWorktreesByRepo(state) : null
  ]
  if (latest?.inputs.every((input, index) => input === inputs[index])) {
    return latest.copies
  }
  const inUseIdentities = identitiesInUse(state, ownership, directHostByRelayedHost)
  const previous = latest?.copies
  const unchanged =
    previous?.directHostByRelayedHost === directHostByRelayedHost &&
    previous.inUseIdentities.size === inUseIdentities.size &&
    [...inUseIdentities].every((identity) => previous.inUseIdentities.has(identity))
  latest = {
    inputs,
    copies: unchanged ? previous : { directHostByRelayedHost, inUseIdentities }
  }
  return latest.copies
}

function subscribeRelayedWslCopies(listener: () => void): () => void {
  const stops = [
    subscribeRelayedWslHosts(listener),
    subscribeWindowOwnershipSnapshot(listener),
    appRuntimeStatusSubscriptions().subscribeStatuses(listener),
    subscribeAppStoreKeys(
      ['runtimeEnvironments', 'worktreesByRepo', ...SEAM_IN_USE_FIELDS],
      listener
    )
  ]
  return () => stops.forEach((stop) => stop())
}

const currentRelayedWslCopies = (): RelayedWslCopies | undefined =>
  readRelayedWslCopies(useAppStore.getState(), readRuntimeStatuses())

export function useRelayedWslCopies(): RelayedWslCopies | undefined {
  return useSyncExternalStore(
    subscribeRelayedWslCopies,
    currentRelayedWslCopies,
    currentRelayedWslCopies
  )
}

export function useWithoutRelayedWslCopies(rows: readonly Worktree[]): readonly Worktree[] {
  const copies = useRelayedWslCopies()
  return useMemo(
    () => withoutRelayedWslCopies(rows, getWorktreeHostIdentity, copies),
    [rows, copies]
  )
}
