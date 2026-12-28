import React, { useCallback, useMemo, useSyncExternalStore } from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import { toast } from 'sonner'
import {
  BOT_PALETTE_SOURCE_ID,
  type PaletteExtraResult,
  type PaletteExtraSource
} from '@/components/cmd-j/palette-extra-results'
import type { MatchRange } from '../../../../../shared/palette-match/normalized-text'
import { getHostKeyedBotSidebarEntries, botSidebarEntryKey } from '../hosts/bot-sidebar-entry-keys'
import { currentBotPaletteGeneration, revealBotSidebarRowAfterOpen } from './reveal-bot-sidebar-row'
import { matchPaletteDocument } from '../../../../../shared/palette-match/match-document'
import {
  buildPaletteDocument,
  type PaletteDocument
} from '../../../../../shared/palette-match/palette-document'
import { preparePaletteQuery } from '../../../../../shared/palette-match/palette-query'
import {
  chatOpenedByBot,
  openBotWorkspace,
  useBotHomeWorkspaces,
  useBots,
  useBotsEnabled
} from '@/lib/bot-catalog'
import { readBotWaits, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import {
  BotGroupRoomUnavailableError,
  openBotGroup,
  roomOpenedByGroup,
  roomTab,
  roomTabIsElsewhere
} from '@/lib/bot-group-catalog'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectWorkspaceLastActivityAt } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { useBotGroups } from '@/lib/bot-group-list'
import type { Bot } from '../../../../../shared/bot-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botGroupMemberBots } from '../../../../../shared/bots/groups/bot-group-roster'
import {
  arrangeBotSidebarEntries,
  botSidebarEntryRecency,
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarEntryActivity
} from '../../../../../shared/bots/sidebar/bot-sidebar-view'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import {
  folderWorkspaceRepoId,
  getFolderWorkspaceHostIdentity
} from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  BotGroupPaletteAvatar,
  BotGroupPaletteLine,
  BotPaletteAvatar,
  BotPaletteLine,
  BotPaletteUpNext,
  readOfflineHostKey
} from './bot-palette-line'
import {
  activeTabOf,
  readListedBot,
  readListedGroup,
  requestOpenedChatFocus
} from './bot-palette-open-focus'
import { useBotHostLabels } from '../hosts/use-bot-host-label'
import { PaletteHostBadgeChip } from '@/components/worktree-jump/rows/worktree-jump-palette-row-content'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import {
  getWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { botErrorMessage } from '../core/bot-presentation'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { useBotPurposes } from '../create/use-bot-purposes'

const BOT_PALETTE_EMPTY_QUERY_CAP = 3
const PALETTE_BOT_VIEW = { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' } as const

/** Bots and groups in Cmd+J, drawn as their sidebar rows; Enter opens a bot's Home chat or a group's room. */
export function useBotPaletteSource({
  query,
  visible
}: {
  query: string
  visible: boolean
}): PaletteExtraSource | null {
  const shown = useBotsEnabled()
  const bots = useBots()
  const groups = useBotGroups()
  const folderWorkspaces = useBotHomeWorkspaces(bots, groups)
  const folderActivityStamps = useAppStoreKey('folderActivityStamps')
  const ownershipIndex = useWindowOwnershipIndex()
  const purposes = useBotPurposes(shown && visible)
  // Which bot servers are unreachable, as one string so the catalog rebuilds only when that changes.
  const offlineHosts = useSyncExternalStore(
    subscribeToBotChanges,
    readOfflineHostKey,
    readOfflineHostKey
  )
  const entries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  // Read only while the palette shows, since this source stays mounted while it is closed.
  const hostLabels = useBotHostLabels(
    visible
      ? entries.map((entry) => (entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId))
      : []
  )
  const homeIdentities = useMemo(
    () => new Set(entries.map((entry) => getFolderWorkspaceHostIdentity(entry.home))),
    [entries]
  )
  // A home is listed as its owner, never as a workspace; its chats stay in Open Tabs and recents.
  // Stable across queries, so open tabs aren't recomputed by a keystroke that only changes bot results.
  const hidesWorkspace = useCallback(
    (worktree: Worktree) => homeIdentities.has(getWorktreeHostIdentity(worktree)),
    [homeIdentities]
  )
  const homeOwnerName = useMemo(() => {
    const names = new Map(
      entries.map((entry) => [
        getFolderWorkspaceHostIdentity(entry.home),
        entry.kind === 'bot' ? entry.bot.name : entry.group.name
      ])
    )
    // Homes share one project group, so one left behind by a deleted bot is still known as a home.
    const homes = new Set(entries.map(({ home }) => folderWorkspaceRepoId(home.projectGroupId)))
    return (worktree: Worktree) =>
      homes.has(worktree.repoId)
        ? (shown && names.get(getWorktreeHostIdentity(worktree))) || null
        : undefined
  }, [entries, shown])
  // Query-independent: order, match documents, and lazily built rows, rebuilt only when the catalog changes.
  const catalog = useMemo(() => {
    if (!shown) {
      return []
    }
    const homeActivityAt = (home: FolderWorkspace): number =>
      selectWorkspaceLastActivityAt(
        folderActivityStamps,
        home,
        getFolderWorkspaceHostIdentity(home)
      )
    const activityOf = (entry: (typeof entries)[number]): BotSidebarEntryActivity => ({
      asleep: false,
      signal: entry.kind === 'bot' && readBotWaits(entry.bot).length > 0 ? 'attention' : null,
      activityAt:
        entry.kind === 'bot'
          ? homeActivityAt(entry.home)
          : (entry.group.latest?.at ?? homeActivityAt(entry.home))
    })
    // Waiting on you first, then newest activity, as the section reads with no query.
    return arrangeBotSidebarEntries(entries, PALETTE_BOT_VIEW, activityOf).map((entry) => {
      const purpose = entry.kind === 'bot' ? (purposes.get(botRefKey(entry.bot)) ?? '') : ''
      const name = entry.kind === 'bot' ? entry.bot.name : entry.group.name
      const id = `${entry.kind}:${entry.id}`
      const hostId = entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
      const hostLabel = hostLabels.get(hostId) ?? null
      const markerWindowKey = getWorkspaceMarkerWindowKey(
        folderWorkspaceKey(entry.home.id),
        hostId,
        ownershipIndex
      )
      let row: BotPaletteRow | null = null
      const offline = offlineHosts.split('\n').includes(hostId)
      return {
        purpose,
        at: botSidebarEntryRecency(entry, activityOf(entry).activityAt),
        document: botPaletteDocument(id, name, purpose),
        row: (): BotPaletteRow => {
          if (row === null) {
            row =
              entry.kind === 'bot'
                ? botRow(id, entry.bot, entry.home, purpose, offline, hostLabel, markerWindowKey)
                : groupRow(
                    id,
                    entry.group,
                    entry.home,
                    botGroupMemberBots(entry.group, bots),
                    hostLabel,
                    markerWindowKey
                  )
          }
          return row
        }
      }
    })
  }, [
    bots,
    entries,
    folderActivityStamps,
    hostLabels,
    offlineHosts,
    ownershipIndex,
    purposes,
    shown
  ])
  const results = useMemo(() => {
    const prepared = preparePaletteQuery(query)
    if (prepared.state === 'empty') {
      return catalog.map((item, order): PaletteExtraResult => ({
        ...item.row(),
        order,
        lastActiveAt: item.at,
        titleRanges: [],
        rank: null,
        qualityClass: null
      }))
    }
    if (prepared.state !== 'ready') {
      return []
    }
    return catalog.flatMap((item, order): PaletteExtraResult[] => {
      const match = matchPaletteDocument({
        document: item.document,
        tokens: prepared.tokens,
        normalizedQuery: prepared.normalized,
        tokenCountBeforeDeduplication: prepared.tokenCountBeforeDeduplication
      })
      if (!match) {
        return []
      }
      const purposeRanges = match.rangesByField.get(PURPOSE_FIELD_ID) ?? []
      const row = item.row()
      return [
        {
          ...row,
          // Only rows whose purpose matched get a new line; the rest reuse the catalog's element.
          ...(purposeRanges.length > 0 && row.purposeLine
            ? { line: row.purposeLine(purposeRanges) }
            : {}),
          order,
          lastActiveAt: item.at,
          titleRanges: match.rangesByField.get(NAME_FIELD_ID) ?? [],
          rank: match.rank,
          qualityClass: match.qualityClass
        }
      ]
    })
  }, [catalog, query])
  return useMemo(
    () => ({
      id: BOT_PALETTE_SOURCE_ID,
      catalogSize: catalog.length,
      sectionLabel: (t) => t('bots.palette.section', 'Bots'),
      emptyQueryCap: BOT_PALETTE_EMPTY_QUERY_CAP,
      emptyQueryPlacement: 'first',
      // Bot names are few and deliberate, so they win ties and sit above Workspaces.
      typedPlacement: 'before-workspaces',
      leadsOnTie: true,
      results,
      hidesWorkspace,
      homeOwnerName
    }),
    [catalog.length, hidesWorkspace, homeOwnerName, results]
  )
}

const NAME_FIELD_ID = 'name'
const PURPOSE_FIELD_ID = 'purpose'

/** Name first, purpose as supporting text, profiled as the seam's fields are. */
function botPaletteDocument(id: string, name: string, purpose: string): PaletteDocument {
  return buildPaletteDocument({
    id,
    visibleFields: [
      {
        id: NAME_FIELD_ID,
        profile: 'structured-label',
        text: name,
        role: 'primary',
        destinationEligible: true
      },
      {
        id: PURPOSE_FIELD_ID,
        profile: 'prose',
        text: purpose,
        role: 'secondary',
        destinationEligible: false
      }
    ],
    evidence: []
  })
}

type BotPaletteRow = Omit<
  PaletteExtraResult,
  'order' | 'lastActiveAt' | 'titleRanges' | 'rank' | 'qualityClass'
> & {
  /** The row's line showing which part of its purpose matched; bots only. */
  purposeLine?: (ranges: readonly MatchRange[]) => React.ReactNode
}

function botRow(
  id: string,
  bot: Bot,
  home: FolderWorkspace,
  purpose: string,
  offline: boolean,
  hostLabel: string | null,
  markerWindowKey: string | null
): BotPaletteRow {
  const skipHostReads = markerWindowKey !== null
  return {
    id,
    title: bot.name,
    // An unreachable server outranks paused: its picture and name dim, its line says it's disconnected.
    dimmed: bot.paused && !offline,
    // An unreachable server's bot fails to open: its picture and name dim, its line says it's disconnected.
    subdued: offline,
    leading: <BotPaletteAvatar bot={bot} home={home} />,
    line: (
      <BotPaletteLine
        bot={bot}
        home={home}
        purpose={purpose}
        purposeRanges={null}
        skipHostReads={skipHostReads}
      />
    ),
    purposeLine: (ranges) => (
      <BotPaletteLine
        bot={bot}
        home={home}
        purpose={purpose}
        purposeRanges={ranges}
        skipHostReads={skipHostReads}
      />
    ),
    trailing: (
      <>
        {markerWindowKey ? <WindowMarkerBadge windowKey={markerWindowKey} /> : null}
        <PaletteHostBadgeChip badge={hostLabel ? { hostId: bot.hostId, label: hostLabel } : null} />
        {markerWindowKey ? null : <BotPaletteUpNext bot={bot} />}
      </>
    ),
    opensChat: () => chatOpenedByBot(bot),
    onSelect: () => {
      const generation = currentBotPaletteGeneration()
      let quiet = false
      openBotWorkspace(bot, { onQuietStop: () => (quiet = true) })
        .then((opened) => {
          if (!opened) {
            if (!quiet) {
              toast.error(botErrorMessage(undefined))
            }
            return
          }
          // Routed to another window: never mutate main's focus or sidebar selection.
          if (markerWindowKey !== null) {
            return
          }
          // A palette opened or anything selected since: leave focus and the sidebar to that.
          if (generation !== currentBotPaletteGeneration()) {
            return
          }
          const tabId =
            activeTabOf(folderWorkspaceKey(home.id)) ??
            (bot.chatSessionId ? structuredAgentSessionTabId(bot.chatSessionId) : null)
          if (!tabId) {
            return
          }
          // Ask for the opened chat's composer outright, so the reveal waits on a focus that is coming.
          requestOpenedChatFocus(tabId)
          revealBotSidebarRowAfterOpen({
            sidebarKey: botSidebarEntryKey(bot),
            readEntry: () => readListedBot(bot),
            generation,
            destinationTabId: tabId
          })
        })
        .catch((error: unknown) => toast.error(botErrorMessage(error)))
    }
  }
}

function groupRow(
  id: string,
  group: BotGroup,
  home: FolderWorkspace,
  members: readonly Bot[],
  hostLabel: string | null,
  markerWindowKey: string | null
): BotPaletteRow {
  return {
    id,
    title: group.name,
    leading: <BotGroupPaletteAvatar group={group} members={members} />,
    line: <BotGroupPaletteLine group={group} home={home} members={members} />,
    trailing: (
      <>
        {markerWindowKey ? <WindowMarkerBadge windowKey={markerWindowKey} /> : null}
        <PaletteHostBadgeChip
          badge={hostLabel ? { hostId: group.hostId, label: hostLabel } : null}
        />
      </>
    ),
    opensChat: () => roomOpenedByGroup(group),
    onSelect: () => {
      const generation = currentBotPaletteGeneration()
      // Focus the room that opened, including a restored thread.
      openBotGroup(group).then(
        (roomId) => {
          if (roomId === null) {
            return
          }
          const tabId = roomTab(useAppStore.getState(), group, roomId)?.id ?? null
          if (
            generation !== currentBotPaletteGeneration() ||
            !tabId ||
            roomTabIsElsewhere(group, tabId)
          ) {
            return
          }
          requestOpenedChatFocus(tabId)
          revealBotSidebarRowAfterOpen({
            sidebarKey: botSidebarEntryKey(group),
            readEntry: () => readListedGroup(group),
            generation,
            destinationTabId: tabId
          })
        },
        (error: unknown) => {
          // Routed to the window that owns the group (or already reported): nothing to add here.
          if (error instanceof BotGroupRoomUnavailableError && error.userNotified) {
            return
          }
          toast.error(botErrorMessage(error))
        }
      )
    }
  }
}
