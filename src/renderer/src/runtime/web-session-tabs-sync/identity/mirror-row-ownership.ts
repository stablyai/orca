// Shared workspaces mirror multiple runtimes; each frame can retire only its own rows (#31983).

import { maybeSharedBotHost } from '../../hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import { getBrowserPageRemoteOwnerEnvironmentId } from '../../browser/ownership/remote-browser-tab-ownership'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  isSharedFolderWorkspaceId,
  shareIdOfSharedHostEnvironment
} from '#shared/workspace/identity/shared-folder-workspace-id'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRemoteRuntimePtyEnvironmentId } from '../../hosted-terminals/identity/remote-runtime-pty-owner'
import type { WebSessionTabsSyncState } from '../state'
import { environmentIdsMirroringLocalTab } from './tracking-mappings'
import { isRemovedRuntimeEnvironmentId } from '@/store/host-catalog/removed-runtime-host-rows'

// Without a catalog, conservatively treat every runtime named by a row as live.
export type RuntimeEnvironmentCatalogState = Partial<
  Pick<
    AppState,
    'removedRuntimeEnvironmentIds' | 'runtimeEnvironments' | 'runtimeEnvironmentCatalogSettled'
  >
>
export type MirrorRowOwnershipState = WebSessionTabsSyncState & RuntimeEnvironmentCatalogState

/** A runtime that can still publish: not removed, and listed once the catalog has settled. */
export function isLiveEnvironment(
  state: RuntimeEnvironmentCatalogState,
  environmentId: string
): boolean {
  if (isRemovedRuntimeEnvironmentId(environmentId, state.removedRuntimeEnvironmentIds)) {
    return false
  }
  // A shared agent's host is on no paired-server list, yet live while the share lasts; until the
  // shares are known, any host may be one.
  if (maybeSharedBotHost(environmentId)) {
    return true
  }
  if (state.runtimeEnvironmentCatalogSettled !== true || !state.runtimeEnvironments) {
    return true
  }
  return state.runtimeEnvironments.some((environment) => environment.id === environmentId)
}

/** Shared hosts publish under `folder:shared~<shareId>~<raw>` and never co-own raw `folder:<raw>` rows. */
function canEnvironmentOwnWorkspace(
  environmentId: string,
  worktreeId: string | undefined
): boolean {
  if (!worktreeId || !shareIdOfSharedHostEnvironment(environmentId)) {
    return true
  }
  const scope = parseWorkspaceKey(worktreeId)
  return scope?.type !== 'folder' || isSharedFolderWorkspaceId(scope.folderWorkspaceId)
}

// Pane bindings determine ownership; before the first handle, use the last publishing frames.
// Preserve rows owned only by another live runtime.
export function isMirroredTerminalOfAnotherEnvironment(
  state: MirrorRowOwnershipState,
  tab: TerminalTab,
  environmentId: string
): boolean {
  const owners = new Set<string>()
  for (const ptyId of [
    tab.ptyId,
    ...Object.values(state.terminalLayoutsByTabId[tab.id]?.ptyIdsByLeafId ?? {})
  ]) {
    const owner = ptyId ? getRemoteRuntimePtyEnvironmentId(ptyId) : null
    if (
      owner &&
      canEnvironmentOwnWorkspace(owner, tab.worktreeId) &&
      isLiveEnvironment(state, owner)
    ) {
      owners.add(owner)
    }
  }
  if (owners.size === 0) {
    for (const owner of environmentIdsMirroringLocalTab(tab.worktreeId, tab.id)) {
      if (canEnvironmentOwnWorkspace(owner, tab.worktreeId) && isLiveEnvironment(state, owner)) {
        owners.add(owner)
      }
    }
  }
  return owners.size > 0 && !owners.has(environmentId)
}

/** A chat names its host; this machine's or another live paired runtime's chat is theirs to retire. */
export function isAgentSessionTabOfAnotherHost(
  state: MirrorRowOwnershipState,
  tab: Pick<Tab, 'executionHostId'> & { worktreeId?: string },
  publisherExecutionHostId: string
): boolean {
  if (!tab.executionHostId || tab.executionHostId === publisherExecutionHostId) {
    return false
  }
  // Why: only this machine or a live paired runtime can publish chats; any other stamp is stale.
  const host = parseExecutionHostId(tab.executionHostId)
  return (
    host?.kind === 'local' ||
    (host?.kind === 'runtime' &&
      canEnvironmentOwnWorkspace(host.environmentId, tab.worktreeId) &&
      isLiveEnvironment(state, host.environmentId))
  )
}

const NO_CHATS: ReadonlySet<string> = new Set()
const pairedChatIdsByTabs = new WeakMap<readonly Tab[], ReadonlySet<string>>()

/** Tab ids of paired computers' chats in the floating workspace: this window alone places them,
 *  since this computer's saved layout never lists them. Removing a computer purges its rows. */
export function pairedFloatingChatIds(
  state: Partial<Pick<AppState, 'unifiedTabsByWorktree'>>,
  workspace: string
): ReadonlySet<string> {
  const tabs = state.unifiedTabsByWorktree?.[workspace]
  if (!tabs || workspace !== FLOATING_TERMINAL_WORKTREE_ID) {
    return NO_CHATS
  }
  let ids = pairedChatIdsByTabs.get(tabs)
  if (!ids) {
    const chats = tabs.filter(
      (tab) =>
        tab.contentType === 'agent-session' &&
        parseExecutionHostId(tab.executionHostId)?.kind === 'runtime'
    )
    ids = new Set(chats.map((tab) => tab.id))
    pairedChatIdsByTabs.set(tabs, ids)
  }
  return ids
}

/** This desktop's own page or a live other runtime's; a removed runtime's page is free to reclaim (#38136). */
export function isBrowserPageOfAnotherHost(
  state: MirrorRowOwnershipState,
  page: Pick<BrowserPage, 'id' | 'browserRuntimeEnvironmentId'> & { worktreeId?: string },
  environmentId: string,
  worktreeId?: string
): boolean {
  const owner = getBrowserPageRemoteOwnerEnvironmentId(state, page)
  return (
    owner === null ||
    (owner !== environmentId &&
      canEnvironmentOwnWorkspace(owner, worktreeId ?? page.worktreeId) &&
      isLiveEnvironment(state, owner))
  )
}

/** A row naming our own or a live peer's page is an echo from a server we serve, not its tab (#38136). */
export function createAnotherHostBrowserTabMatcher(
  state: MirrorRowOwnershipState,
  worktreeId: string,
  environmentId: string
): (tab: { browserPageId: string; browserWorkspaceId: string }) => boolean {
  const pageById = new Map<string, BrowserPage>()
  const otherHostWorkspaceIds = new Set<string>()
  for (const workspace of state.browserTabsByWorktree[worktreeId] ?? []) {
    for (const candidate of state.browserPagesByWorkspace[workspace.id] ?? []) {
      if (!pageById.has(candidate.id)) {
        pageById.set(candidate.id, candidate)
      }
      if (isBrowserPageOfAnotherHost(state, candidate, environmentId, worktreeId)) {
        otherHostWorkspaceIds.add(workspace.id)
      }
    }
  }
  return (tab) => {
    const page = pageById.get(tab.browserPageId)
    return page
      ? isBrowserPageOfAnotherHost(state, page, environmentId, worktreeId)
      : otherHostWorkspaceIds.has(tab.browserWorkspaceId)
  }
}
