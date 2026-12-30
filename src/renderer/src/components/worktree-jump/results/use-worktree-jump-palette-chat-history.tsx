import { MessageSquare } from 'lucide-react'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { botGroupSessionIds } from '#shared/bots/groups/bot-group'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { indexHiddenProjects } from '#shared/project/catalog/hidden-projects'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
import { getProjectGroupExecutionHostIdForRows } from '#shared/sidebar-list/hosts/host-filtering'
import { encodePaletteIdentity } from '#shared/palette-match/palette-ranking'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import {
  createPaletteChatNames,
  type PaletteChat,
  type PaletteChatRoom
} from '@/components/cmd-j/palette-chat-names'
import {
  BOT_PALETTE_SOURCE_ID,
  matchPaletteExtraFields
} from '@/components/cmd-j/palette-extra-results'
import { resolveWorktreeFilterHostId } from '@/components/cmd-j/palette-filter-options'
import { getPaletteHostBadge } from '@/components/cmd-j/palette-host-badge'
import { PaletteHostBadgeChip } from '@/components/cmd-j/PaletteHostBadgeChip'
import {
  capPaletteSection,
  PALETTE_SECTION_RENDER_CAP
} from '@/components/cmd-j/palette-section-render-cap'
import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { isPaletteSearchableWorktree } from '@/lib/workspace/search/worktrees/worktree-palette-search'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { useBotGroups } from '@/lib/bot-group-list'
import { botGroupRoomOfRow } from '@/lib/bot-group-room-history'
import { paletteChatId } from '@/lib/workspace/search/palette/palette-chat-id'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import {
  getPaletteWorktreeExecutionHostId,
  resolvePaletteRepoForWorktree
} from '@/lib/workspace/search/palette-repo-resolution'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { PaletteLocationChip } from '../rows/worktree-jump-palette-row-content'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteOpenTabs } from '../tabs/use-worktree-jump-palette-open-tabs'
import type { WorktreeJumpPaletteWorktrees } from '../workspaces/use-worktree-jump-palette-worktrees'
import type { ExtraPaletteItem, OpenTabPaletteItem } from '../worktree-jump-palette-model'
import {
  CHAT_HISTORY_SECTION_ID,
  CHATS_ALONE,
  createChatHistoryPaint,
  type ChatHistoryResults
} from './palette-chat-history-placement'
import type { WorktreeJumpPaletteExtraResults } from './use-worktree-jump-palette-extra-results'
import type { WorktreeJumpPaletteFilter } from './use-worktree-jump-palette-filter'

type Input = WorktreeJumpPaletteStoreState &
  WorktreeJumpPaletteLocalState &
  WorktreeJumpPaletteFilter &
  WorktreeJumpPaletteWorktrees &
  WorktreeJumpPaletteExtraResults &
  WorktreeJumpPaletteOpenTabs & { scoped: boolean }

const chatIdOfTab = (item: OpenTabPaletteItem): string =>
  item.type === 'workspace-tab' && item.result.contentType === 'agent-session'
    ? paletteChatId(item.result.executionHostId ?? LOCAL_EXECUTION_HOST_ID, item.result.entityId)
    : ''

/** Drops rows that open a chat in `shown`, asking only as many as can be listed. */
function withoutShown(
  items: ExtraPaletteItem[],
  shown: ReadonlySet<string>,
  cap: number
): ExtraPaletteItem[] {
  const kept: ExtraPaletteItem[] = []
  for (const item of items) {
    if (kept.length >= cap || !shown.has(item.result.opensChat?.() ?? '')) {
      kept.push(item)
    }
  }
  return kept
}

/** Which computers, workspaces and group rooms may list chats, and whose home a workspace is. */
function usePaletteChatPlaces(input: Input, active: boolean) {
  const { filterModel, filterPredicate, projectGroups, searchScopeWorktrees, workspaces } = input
  const botsEnabled = useBotsEnabled()
  const bots = useBots(botsEnabled)
  const groups = useBotGroups(botsEnabled)
  const hostOf = useMemo(() => {
    const { repoById, defaultHostId } = filterModel
    return (workspace: Worktree) =>
      getPaletteWorktreeExecutionHostId(workspace) ??
      resolveWorktreeFilterHostId(workspace, repoById, defaultHostId)
  }, [filterModel])
  const hostIds = useMemo(() => {
    const listed = filterPredicate ? workspaces.filter(filterPredicate.matchesWorktree) : workspaces
    return [...new Set(active ? listed.map(hostOf) : [])]
  }, [active, filterPredicate, hostOf, workspaces])
  const homeNames = useMemo(() => {
    const names = new Map<string, string>()
    for (const { hostId, folderWorkspaceId, name } of [...bots, ...groups]) {
      names.set(paletteChatId(hostId, folderWorkspaceKey(folderWorkspaceId)), name)
    }
    return names
  }, [bots, groups])
  const scope = useMemo(() => {
    const listedGroups = new Set(
      projectGroups.map((group) =>
        paletteChatId(
          getProjectGroupExecutionHostIdForRows(group, LOCAL_EXECUTION_HOST_ID),
          group.id
        )
      )
    )
    // A computer keeps its bots' homes in one project group that it never lists, so a home is still
    // known as one after its bot is gone.
    const isBotHome = (workspace: Worktree): boolean => {
      const groupId = projectGroupIdFromRepoId(workspace.repoId)
      return (
        !!groupId &&
        !isThreadHomeRequestOrGroup(groupId) &&
        !listedGroups.has(paletteChatId(hostOf(workspace), groupId))
      )
    }
    return new Set(
      searchScopeWorktrees.flatMap((workspace) => {
        const id = paletteChatId(hostOf(workspace), workspace.id)
        return homeNames.has(id) || !isBotHome(workspace) ? [id] : []
      })
    )
  }, [homeNames, hostOf, projectGroups, searchScopeWorktrees])
  const rooms = useMemo(
    () =>
      new Map(
        groups.flatMap((group) =>
          [group, ...(group.threads ?? [])].map((room) => {
            const id = paletteChatId(group.hostId, room.id)
            const chatRoom: PaletteChatRoom = {
              id,
              hostId: group.hostId,
              sessionIds: botGroupSessionIds([room]),
              workspaceId: folderWorkspaceKey(group.folderWorkspaceId),
              name: botGroupRoomLabel(group, room === group ? undefined : room.id)
            }
            return [id, chatRoom] as const
          })
        )
      ),
    [groups]
  )
  const sameHosts = useShallow((ids: typeof hostIds) => ids)
  const sameScope = useShallow((ids: typeof scope) => ids)
  return { hostIds: sameHosts(hostIds), scope: sameScope(scope), rooms, homeNames }
}

/** The lists may have changed since the row was drawn, so choosing it asks the store itself. */
function isOpenable(
  { id, hostId, sessionId, workspaceId }: PaletteChat,
  isHome: boolean,
  defaultHostId: ExecutionHostId
): boolean {
  const structuredSession = { sessionId, workspaceId }
  const groups = readBotGroupsOnHost(hostId) ?? []
  const room = botGroupRoomOfRow(groups, { structuredSession })
  const { getKnownWorktreeById, repos } = useAppStore.getState()
  const workspace = getKnownWorktreeById(workspaceId, hostId)
  const isOwned = [...readHostBots(hostId), ...groups].some(
    (owner) => folderWorkspaceKey(owner.folderWorkspaceId) === workspaceId
  )
  const opens = paletteChatId(hostId, room?.roomId ?? sessionId)
  return (
    opens === id &&
    (isOwned || !isHome) &&
    !!workspace &&
    isPaletteSearchableWorktree(workspace, indexHiddenProjects(repos, defaultHostId))
  )
}

/** Saved chats whose names match, as rows; one that another listed row opens is left to that row. */
export function useWorktreeJumpPaletteChatHistory(input: Input) {
  const { openSession, openingKey, filter, expandedSectionCaps, extraSections } = input
  const { hostOptions, hostFilterActive, selectedItemId } = input
  const { resolveWorktree, repoMap, repoByHostIdentity, defaultHostId } = input
  const active = !!openSession && !input.scoped && !input.taskSourceUrl
  const query = active ? input.paletteSearchQuery : ''
  const { hostIds, scope, rooms, homeNames } = usePaletteChatPlaces(input, active)
  const opening = useMemo(() => ({ openingKey, ...createPaletteChatNames() }), [openingKey])
  // Until something is typed no row depends on the names.
  const names = useSyncExternalStore(
    query ? opening.subscribe : subscribeToNothing,
    opening.getNames
  )
  useEffect(() => opening.followOnly(hostIds), [hostIds, opening])
  useEffect(() => () => opening.followOnly([]), [opening])
  const search = useMemo(() => ({ openingKey, query, filter }), [openingKey, query, filter])
  const [paint] = useState(createChatHistoryPaint)

  const capOf = (key: string): number =>
    PALETTE_SECTION_RENDER_CAP + (expandedSectionCaps[key] ?? 0)
  const tabsCap = capOf('open-tabs')
  const botsCap = capOf(`extra:${BOT_PALETTE_SOURCE_ID}`)
  const expanded = expandedSectionCaps[`extra:${CHAT_HISTORY_SECTION_ID}`] ?? 0
  const tabIndexById = useMemo(
    () => new Map(input.openTabItems.map((tab, index) => [tab.id, index])),
    [input.openTabItems]
  )
  // A selected tab past the cap stays listed; any other selection changes nothing here.
  const keptTabId = (tabIndexById.get(selectedItemId) ?? 0) >= tabsCap ? selectedItemId : null
  const listedNow = useMemo(() => {
    if (!query) {
      return new Set<string>()
    }
    const tabs = capPaletteSection(input.openTabItems, tabsCap, (tab) => tab.id === keptTabId)
    const bots = extraSections.flatMap(({ items }) => items.slice(0, botsCap))
    const opened = bots.map((item) => item.result.opensChat?.() ?? '')
    return new Set([...tabs.visible.map(chatIdOfTab), ...opened])
  }, [botsCap, extraSections, input.openTabItems, keptTabId, query, tabsCap])
  const listed = useShallow((ids: typeof listedNow) => ids)(listedNow)

  const { chats, count } = useMemo(() => {
    const painted = paint.read(search)
    const rows = painted ? [...painted.slot.visible, ...painted.end.visible] : []
    const held = rows.flatMap((item) => {
      const chat = item.type === 'extra' && names.find(item.result.id, rooms)
      return chat && scope.has(paletteChatId(chat.hostId, chat.workspaceId)) ? [chat] : []
    })
    const taken = new Set([...listed, ...held.map((chat) => chat.id)])
    // One more than is shown, in case it would be the only one left out.
    const free = Math.max(0, CHATS_ALONE + 1 + expanded - held.length)
    const found = names.search(query, hostIds, rooms, scope, taken, free)
    return { chats: [...held, ...found.chats], count: held.length + found.count }
  }, [expanded, hostIds, listed, names, paint, query, rooms, scope, search])
  // A later row that opens a chat already painted here would be its second one.
  const otherRows = useMemo(() => {
    if (chats.length === 0) {
      return { openTabItems: input.openTabItems, extraSections }
    }
    const shown = new Set(chats.map((chat) => chat.id))
    return {
      openTabItems: input.openTabItems.filter((item) => !shown.has(chatIdOfTab(item))),
      extraSections: extraSections
        .map(({ source, items }) => ({ source, items: withoutShown(items, shown, botsCap) }))
        .filter(({ items }) => items.length > 0)
    }
  }, [botsCap, chats, extraSections, input.openTabItems])

  const items = useMemo(
    () =>
      chats.map((chat, order): ExtraPaletteItem => {
        const { id, hostId, agent, name: title } = chat
        const workspace = resolveWorktree(chat.workspaceId, hostId)
        const owner = homeNames.get(paletteChatId(hostId, chat.workspaceId))
        const repo =
          workspace && !owner
            ? resolvePaletteRepoForWorktree(workspace, repoMap, repoByHostIdentity)
            : undefined
        const fields = [{ id: 'name', text: title, role: 'primary' as const }]
        const match = matchPaletteExtraFields(id, fields, query)
        const badge = getPaletteHostBadge(hostId, hostOptions, hostFilterActive)
        const open = (): void => {
          const now = names.find(id, rooms)
          const place = now && paletteChatId(hostId, now.workspaceId)
          const isHome = !!place && homeNames.has(place)
          if (!place || !scope.has(place) || !isOpenable(now, isHome, defaultHostId)) {
            structuredSessionOpenFeedback.gone(agent)
            return
          }
          paint.pick()
          void activateAiVaultStructuredSession({
            structuredSession: { sessionId: now.sessionId, workspaceId: now.workspaceId },
            agent,
            executionHostId: hostId
          })
        }
        return {
          id: encodePaletteIdentity(['extra', CHAT_HISTORY_SECTION_ID, id]),
          type: 'extra',
          sourceId: CHAT_HISTORY_SECTION_ID,
          result: {
            id,
            title,
            titleRanges: match?.rangesByField.get('name') ?? [],
            rank: match?.rank ?? null,
            qualityClass: match?.qualityClass ?? null,
            lastActiveAt: chat.updatedAt,
            order,
            leading: (
              <span className="text-muted-foreground/85" aria-hidden="true">
                {isTuiAgent(agent) ? (
                  <AgentIcon agent={agent} size={14} />
                ) : (
                  <MessageSquare className="size-3.5" />
                )}
              </span>
            ),
            trailing: (
              <>
                <PaletteHostBadgeChip badge={badge} />
                <PaletteLocationChip
                  repoName={repo?.displayName ?? ''}
                  repoRanges={[]}
                  repoColor={repo?.badgeColor}
                  worktreeName={owner ?? (workspace ? resolveWorktreeDisplayName(workspace) : '')}
                  worktreeRanges={[]}
                />
              </>
            ),
            onSelect: open
          }
        }
      }),
    [
      chats,
      defaultHostId,
      homeNames,
      hostFilterActive,
      hostOptions,
      names,
      paint,
      query,
      repoByHostIdentity,
      repoMap,
      resolveWorktree,
      rooms,
      scope
    ]
  )

  useEffect(
    () => () => {
      const usage = paint.takeUsage()
      if (usage) {
        window.api.telemetryCountOpen?.({ kind: 'chat_history', ...usage })
      }
    },
    [openSession, paint]
  )
  const chatHistory = useMemo<ChatHistoryResults>(
    () => ({ search, paint, items, count, expanded }),
    [count, expanded, items, paint, search]
  )
  return { ...otherRows, chatHistory }
}

export type WorktreeJumpPaletteChatHistory = ReturnType<typeof useWorktreeJumpPaletteChatHistory>
