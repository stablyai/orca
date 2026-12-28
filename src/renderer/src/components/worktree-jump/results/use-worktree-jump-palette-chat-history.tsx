import { MessageSquare } from 'lucide-react'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { structuredChatDisplayName } from '#shared/agent-session/view/structured-chat-row-name'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { encodePaletteIdentity } from '#shared/palette-match/palette-ranking'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { createPaletteChatNames } from '@/components/cmd-j/palette-chat-names'
import { matchPaletteExtraFields, paletteChatId } from '@/components/cmd-j/palette-extra-results'
import { getPaletteHostBadge } from '@/components/cmd-j/palette-host-badge'
import { PALETTE_SECTION_RENDER_CAP } from '@/components/cmd-j/palette-section-render-cap'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { structuredChatTabBySessionId } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import {
  PaletteHostBadgeChip,
  PaletteLocationChip
} from '../rows/worktree-jump-palette-row-content'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteOpenTabs } from '../tabs/use-worktree-jump-palette-open-tabs'
import type { ExtraPaletteItem, OpenTabPaletteItem } from '../worktree-jump-palette-model'
import {
  CHAT_HISTORY_SECTION_ID,
  CHATS_ALONE,
  createChatHistoryPaint,
  type ChatHistoryResults
} from './palette-chat-history-placement'
import { usePaletteChatPlaces, type PaletteChatPlacesInput } from './use-palette-chat-places'

type Input = PaletteChatPlacesInput &
  WorktreeJumpPaletteLocalState &
  Pick<WorktreeJumpPaletteOpenTabs, 'openTabItems'> & { scoped: boolean }

function chatIdOfTab(item: OpenTabPaletteItem): string {
  return item.type === 'workspace-tab' && item.result.contentType === 'agent-session'
    ? paletteChatId(item.result.executionHostId ?? LOCAL_EXECUTION_HOST_ID, item.result.entityId)
    : ''
}

/** Saved chats whose names match, as rows; one that another listed row opens is left to that row. */
export function useWorktreeJumpPaletteChatHistory(input: Input) {
  const { openSession, openingKey, filter, expandedSectionCaps, extraSections } = input
  const { hostOptions, hostFilterActive, unifiedTabsByWorktree } = input
  const query = input.scoped || input.taskSourceUrl ? '' : input.paletteSearchQuery
  const { hostIds, chatOf } = usePaletteChatPlaces(input)
  // Each opening orders chats by their age then.
  const opening = useMemo(
    () => ({ openingKey, ...createPaletteChatNames(hostIds) }),
    [hostIds, openingKey]
  )
  const names = useSyncExternalStore(opening.subscribe, opening.getNames)
  const search = useMemo(() => ({ openingKey, query, filter }), [openingKey, query, filter])
  const [paint] = useState(createChatHistoryPaint)
  const matches = useMemo(
    () =>
      names.search(
        query,
        (chat) => chatOf.workspace(chat) !== undefined,
        (chat) => chatOf.room(chat)?.label ?? ''
      ),
    [chatOf, names, query]
  )

  const openTabsCap = PALETTE_SECTION_RENDER_CAP + (expandedSectionCaps['open-tabs'] ?? 0)
  const expanded = expandedSectionCaps[`extra:${CHAT_HISTORY_SECTION_ID}`] ?? 0
  const { chats, count, openTabItems } = useMemo(() => {
    const painted = paint.read(search)
    const rows = painted ? [...painted.slot.visible, ...painted.end.visible] : []
    const held = rows.flatMap((item) => {
      const chat = item.type === 'extra' && names.find(item.result.id)
      return chat && chatOf.workspace(chat) ? [chat] : []
    })
    const heldIds = new Set(held.map(chatOf.destination))
    // A tab that lists a chat already painted here would be its second row.
    const tabs = input.openTabItems.filter((item) => !heldIds.has(chatIdOfTab(item)))
    const listed = new Set([
      ...heldIds,
      ...tabs.slice(0, openTabsCap).map(chatIdOfTab),
      ...extraSections.flatMap(({ items }) => items.map((item) => item.result.opensChat?.() ?? ''))
    ])
    const others = matches.filter((chat) => {
      const id = chatOf.destination(chat)
      // Every member of a room has a chat; the newest stands for the room.
      const isNew = !listed.has(id)
      if (isNew && chat.inRoom) {
        listed.add(id)
      }
      return isNew
    })
    return {
      chats: [...held, ...others.slice(0, CHATS_ALONE + expanded)],
      count: held.length + others.length,
      openTabItems: tabs.length === input.openTabItems.length ? input.openTabItems : tabs
    }
  }, [
    chatOf,
    expanded,
    extraSections,
    input.openTabItems,
    matches,
    names,
    openTabsCap,
    paint,
    search
  ])

  const items = useMemo(
    () =>
      chats.map((chat, order): ExtraPaletteItem => {
        const { hostId, sessionId, agent } = chat
        const id = paletteChatId(hostId, sessionId)
        const room = chatOf.room(chat)
        const workspace = chatOf.workspace(chat)
        const tab = structuredChatTabBySessionId(unifiedTabsByWorktree, chat.workspaceId, sessionId)
        const onTabHost = (tab?.executionHostId ?? LOCAL_EXECUTION_HOST_ID) === hostId
        const alias = onTabHost ? tab?.customLabel : null
        const source = chat.userNamed ? 'user' : undefined
        const title = room?.label ?? structuredChatDisplayName(alias, chat.name, '', source)
        const fields = [{ id: 'name', text: title, role: 'primary' as const }]
        const match = matchPaletteExtraFields(id, fields, query)
        const icon = !room && isTuiAgent(agent) ? <AgentIcon agent={agent} size={14} /> : null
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
                {icon ?? <MessageSquare className="size-3.5" />}
              </span>
            ),
            trailing: (
              <>
                <PaletteHostBadgeChip
                  badge={getPaletteHostBadge(hostId, hostOptions, hostFilterActive)}
                />
                <PaletteLocationChip
                  repoName={room ? '' : (workspace?.repoName ?? '')}
                  repoRanges={[]}
                  repoColor={workspace?.repoColor}
                  worktreeName={room?.group ?? workspace?.name ?? ''}
                  worktreeRanges={[]}
                />
              </>
            ),
            onSelect: () => {
              paint.pick()
              // Its host says so when the chat is gone; a moved one opens where it lives now.
              const { workspaceId } = names.find(id) ?? chat
              const structuredSession = { sessionId, workspaceId }
              void activateAiVaultStructuredSession({
                structuredSession,
                agent,
                executionHostId: hostId
              })
            }
          }
        }
      }),
    [chatOf, chats, hostFilterActive, hostOptions, names, paint, query, unifiedTabsByWorktree]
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
