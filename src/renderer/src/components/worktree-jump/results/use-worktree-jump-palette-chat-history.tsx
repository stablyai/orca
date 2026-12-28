import { MessageSquare } from 'lucide-react'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { botGroupSessionIds } from '#shared/bots/groups/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { encodePaletteIdentity } from '#shared/palette-match/palette-ranking'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import {
  createPaletteChatNames,
  paletteChatId,
  type PaletteChat
} from '@/components/cmd-j/palette-chat-names'
import {
  BOT_PALETTE_SOURCE_ID,
  matchPaletteExtraFields
} from '@/components/cmd-j/palette-extra-results'
import { resolveWorktreeFilterHostId } from '@/components/cmd-j/palette-filter-options'
import { getPaletteHostBadge } from '@/components/cmd-j/palette-host-badge'
import {
  capPaletteSection,
  PALETTE_SECTION_RENDER_CAP
} from '@/components/cmd-j/palette-section-render-cap'
import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { useBotGroups } from '@/lib/bot-group-list'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import {
  getPaletteWorktreeExecutionHostId,
  resolvePaletteRepoForWorktree
} from '@/lib/workspace/search/palette-repo-resolution'
import { useShallow } from '@/store/shallow'
import {
  PaletteHostBadgeChip,
  PaletteLocationChip
} from '../rows/worktree-jump-palette-row-content'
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

const chatIdOf = (chat: PaletteChat): string => paletteChatId(chat.hostId, chat.opensId)
const chatIdOfTab = (item: OpenTabPaletteItem): string =>
  item.type === 'workspace-tab' && item.result.contentType === 'agent-session'
    ? paletteChatId(item.result.executionHostId ?? LOCAL_EXECUTION_HOST_ID, item.result.entityId)
    : ''

/** Which computers, workspaces and group rooms may list chats; no search depends on their activity. */
function usePaletteChatPlaces(input: Input, active: boolean) {
  const { filterModel, filterPredicate, homeOwnerName, searchScopeWorktrees, workspaces } = input
  const groups = useBotGroups(active)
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
  const scope = useMemo(() => {
    const listed = searchScopeWorktrees.filter((workspace) => homeOwnerName?.(workspace) !== null)
    return new Set(listed.map((workspace) => paletteChatId(hostOf(workspace), workspace.id)))
  }, [homeOwnerName, hostOf, searchScopeWorktrees])
  const rooms = useMemo(
    () =>
      groups.flatMap((group) =>
        [group, ...(group.threads ?? [])].map((room) => ({
          hostId: group.hostId,
          roomId: room.id,
          sessionIds: botGroupSessionIds([room]),
          workspaceId: folderWorkspaceKey(group.folderWorkspaceId),
          name: botGroupRoomLabel(group, room === group ? undefined : room.id)
        }))
      ),
    [groups]
  )
  const sameHosts = useShallow((ids: typeof hostIds) => ids)
  const sameScope = useShallow((ids: typeof scope) => ids)
  return { hostIds: sameHosts(hostIds), scope: sameScope(scope), rooms }
}

/** Saved chats whose names match, as rows; one that another listed row opens is left to that row. */
export function useWorktreeJumpPaletteChatHistory(input: Input) {
  const { openSession, openingKey, filter, expandedSectionCaps, extraSections } = input
  const { hostOptions, hostFilterActive, selectedItemId } = input
  const { resolveWorktree, repoMap, repoByHostIdentity, homeOwnerName } = input
  const active = !!openSession && !input.scoped && !input.taskSourceUrl
  const query = active ? input.paletteSearchQuery : ''
  const { hostIds, scope, rooms } = usePaletteChatPlaces(input, active)
  // Each opening orders chats by their age then.
  const opening = useMemo(() => ({ openingKey, ...createPaletteChatNames() }), [openingKey])
  const names = useSyncExternalStore(opening.subscribe, opening.getNames)
  useEffect(() => opening.follow(hostIds), [hostIds, opening])
  useEffect(() => () => opening.follow([]), [opening])
  const search = useMemo(() => ({ openingKey, query, filter }), [openingKey, query, filter])
  const [paint] = useState(createChatHistoryPaint)

  const tabsCap = PALETTE_SECTION_RENDER_CAP + (expandedSectionCaps['open-tabs'] ?? 0)
  const botsCap =
    PALETTE_SECTION_RENDER_CAP + (expandedSectionCaps[`extra:${BOT_PALETTE_SOURCE_ID}`] ?? 0)
  const expanded = expandedSectionCaps[`extra:${CHAT_HISTORY_SECTION_ID}`] ?? 0
  // A selected tab past the cap stays listed; any other selection changes nothing here.
  const keptTabId = input.openTabItems.slice(tabsCap).find((tab) => tab.id === selectedItemId)?.id
  const listedNow = useMemo(() => {
    const tabs = capPaletteSection(input.openTabItems, tabsCap, (tab) => tab.id === keptTabId)
    const bots = extraSections.flatMap(({ items }) => items.slice(0, botsCap))
    const opened = bots.map((item) => item.result.opensChat?.() ?? '')
    return new Set([...tabs.visible.map(chatIdOfTab), ...opened])
  }, [botsCap, extraSections, input.openTabItems, keptTabId, tabsCap])
  const listed = useShallow((ids: typeof listedNow) => ids)(listedNow)

  const { chats, count } = useMemo(() => {
    const painted = paint.read(search)
    const held = [...(painted?.slot.visible ?? []), ...(painted?.end.visible ?? [])].flatMap(
      (item) => {
        const chat = item.type === 'extra' && names.find(item.result.id, rooms)
        return chat && scope.has(paletteChatId(chat.hostId, chat.workspaceId)) ? [chat] : []
      }
    )
    const from = { hostIds, rooms, scope, listed: new Set([...listed, ...held.map(chatIdOf)]) }
    const found = names.search(query, from, CHATS_ALONE + expanded)
    return { chats: [...held, ...found.chats], count: held.length + found.count }
  }, [expanded, hostIds, listed, names, paint, query, rooms, scope, search])
  // A tab that lists a chat already painted here would be its second row.
  const openTabItems = useMemo(() => {
    const shown = new Set(chats.map(chatIdOf))
    const tabs = input.openTabItems.filter((item) => !shown.has(chatIdOfTab(item)))
    return tabs.length === input.openTabItems.length ? input.openTabItems : tabs
  }, [chats, input.openTabItems])

  const items = useMemo(
    () =>
      chats.map((chat, order): ExtraPaletteItem => {
        const { hostId, name: title } = chat
        const agent = chat.note?.agent
        const id = chatIdOf(chat)
        const workspace = resolveWorktree(chat.workspaceId, hostId)
        const owner = workspace && homeOwnerName?.(workspace)
        const repo =
          workspace && !owner
            ? resolvePaletteRepoForWorktree(workspace, repoMap, repoByHostIdentity)
            : undefined
        const fields = [{ id: 'name', text: title, role: 'primary' as const }]
        const match = matchPaletteExtraFields(id, fields, query)
        const badge = getPaletteHostBadge(hostId, hostOptions, hostFilterActive)
        const open = (): void => {
          const now = names.find(id, rooms)
          if (!now || !scope.has(paletteChatId(hostId, now.workspaceId))) {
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
      homeOwnerName,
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
  return { openTabItems, chatHistory }
}
