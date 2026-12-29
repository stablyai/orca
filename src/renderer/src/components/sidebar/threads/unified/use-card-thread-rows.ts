import { useMemo, useSyncExternalStore } from 'react'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { UNNAMED_THREAD_HOME } from '#shared/folder-workspaces/thread-home'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { isExecutionHostAliasForWorktree } from '@/lib/workspace/ownership/worktree-execution-host-alias'
import { resolveIndexedFolderWorkspaceOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { useTranslate } from '@/i18n/use-translate'
import { useShallow } from '@/store/shallow'
import { useAppStoreEntry, useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useIsWorktreePickingSendTarget } from '../../workspace-card/activity/use-worktree-agent-send-targets'
import { useWorktreeAgentExpansionState } from '../../workspace-card/activity/worktree-card-agents-expansion-state'
import type { WorktreeCardController } from '../../workspace-card/controller/use-worktree-card-controller'
import type { SidebarThread } from '../thread-record'
import {
  earlierCardKey,
  subscribeCardTerminals,
  subscribeEarlierThreads,
  useUnifiedThreads,
  type CardThreads
} from './unified-threads-store'

const paused = () => () => {}
const NONE: readonly SidebarThread[] = []
const noRows = () => NONE
const NO_TABS: readonly Tab[] = []

/** Every tab of a thread without a project, or none while an agent's own row or name says what it is. */
function useThreadHomeTabs(card: WorktreeCardController, listed: boolean): readonly Tab[] {
  const { worktree } = card
  const allTabs = useAppStoreEntry(
    'unifiedTabsByWorktree',
    listed && isThreadHomeWorktree(worktree) ? worktree.id : null
  )
  const ambiguous = useAppStoreKeyWhen(
    !!allTabs?.length,
    'folderWorkspaces',
    (folders) =>
      !!card.folderWorkspaceId &&
      resolveIndexedFolderWorkspaceOwner(folders, card.folderWorkspaceId).kind === 'ambiguous',
    false
  )
  const groups = useAppStoreEntry(
    'groupsByWorktree',
    allTabs && allTabs.length > 1 ? worktree.id : null
  )
  const tabs = useMemo(() => {
    if (!allTabs?.length) {
      return NO_TABS
    }
    const owned = allTabs.filter((tab) =>
      tab.executionHostId
        ? isExecutionHostAliasForWorktree(tab.executionHostId, worktree)
        : !ambiguous
    )
    if (!groups?.length || owned.length < 2) {
      return owned
    }
    const remaining = new Map(owned.map((tab) => [tab.id, tab]))
    const ordered: Tab[] = []
    for (const group of groups) {
      for (const id of group.tabOrder) {
        const tab = remaining.get(id)
        if (tab && tab.groupId === group.id) {
          ordered.push(tab)
          remaining.delete(id)
        }
      }
    }
    return [...ordered, ...remaining.values()]
  }, [allTabs, ambiguous, groups, worktree])
  const agentTabs = useAppStoreEntry(
    'tabsByWorktree',
    tabs.length ? worktree.id : null,
    (terminals) =>
      terminals?.some(
        (terminal) =>
          terminal.launchAgent &&
          tabs.some((tab) => tab.contentType === 'terminal' && tab.entityId === terminal.id)
      ) === true
  )
  return !tabs.length ||
    agentTabs ||
    card.inlineAgentRows.length > 0 ||
    tabs.some(({ contentType }) => contentType === 'agent-session' || contentType === 'room')
    ? NO_TABS
    : tabs
}

/** The rows a card draws under its agents, or null when it has none; always null while the Unified sidebar is off. */
export function useCardThreadRows(
  card: WorktreeCardController,
  { standalone = false } = {}
): CardThreads | null {
  const { worktree } = card
  const identity = getWorktreeHostIdentity(worktree)
  const { showTerminals, showClosedThreads } = useAppStoreKey(
    'settings',
    useShallow((settings) => {
      const view = unifiedSidebarView(settings)
      return {
        showTerminals: view?.plainTerminals === true,
        showClosedThreads: view?.closedThreads === true
      }
    })
  )
  const listed =
    !card.affiliateListMode &&
    !card.compactLine &&
    !card.windowMarkerOwnerKey &&
    !card.windowMarkerLabel
  const current =
    listed &&
    showClosedThreads &&
    !card.compactCards &&
    card.showInlineAgentList &&
    card.isActive &&
    card.activeSurfaceVariant === 'primary' &&
    // Its open threads look closed while the host is away.
    !card.isRuntimeDisconnected &&
    !card.isSshDisconnected
  const readTerminals = useShallow<void, readonly SidebarThread[]>(
    () => useUnifiedThreads.getState().terminalsByWorkspace.get(identity) ?? NONE
  )
  const readEarlier = useShallow<void, readonly SidebarThread[]>(
    () =>
      useUnifiedThreads.getState().earlier.get(earlierCardKey(identity, worktree.repoId)) ?? NONE
  )
  const t = useTranslate()
  const tabs = useThreadHomeTabs(card, listed)
  const replacesTitle =
    tabs.length > 0 &&
    (worktree.displayName === UNNAMED_THREAD_HOME ||
      worktree.displayName === t('threads.untitled', 'New thread')) &&
    worktree.pendingFirstAgentMessageRename !== false &&
    !card.titleRenaming &&
    !card.shouldBeginRename
  // The tabs already include these.
  const readsTerminals = listed && showTerminals && tabs.length === 0
  const terminals = useSyncExternalStore(
    readsTerminals ? subscribeCardTerminals : paused,
    readsTerminals ? readTerminals : noRows
  )
  const earlier = useSyncExternalStore(
    current ? subscribeEarlierThreads : paused,
    current ? readEarlier : noRows
  )
  const hasRows = tabs.length > 0 || terminals.length > 0 || earlier.length > 0

  const drawsAgents =
    card.showInlineAgentList && !card.compactCards && card.inlineAgentRows.length > 0
  const canFold =
    !standalone &&
    hasRows &&
    drawsAgents &&
    card.agentActivityDisplayMode === 'compact' &&
    (card.newCardStyleV2 ||
      card.inlineAgentRows.filter((row) => row.lineage?.parentPaneKey === undefined).length > 1)
  const { compactRootListExpanded } = useWorktreeAgentExpansionState(
    worktree.id,
    worktree.hostId,
    canFold
  )
  const pickingSendTarget = useIsWorktreePickingSendTarget(worktree.id, canFold)
  // These rows belong to the agent list, so folding it folds them too.
  const folded = canFold && !pickingSendTarget && !compactRootListExpanded
  const agents = !drawsAgents
    ? 'none'
    : canFold && !card.newCardStyleV2 && !pickingSendTarget
      ? 'panel'
      : 'list'
  return useMemo(
    () => (hasRows && !folded ? { terminals, tabs, replacesTitle, earlier, agents } : null),
    [hasRows, folded, terminals, tabs, replacesTitle, earlier, agents]
  )
}
