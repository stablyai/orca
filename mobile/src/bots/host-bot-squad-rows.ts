import type { BotSidebarEntryActivity } from '../../../src/shared/bots/bot-sidebar-view'
import { buildBotSidebarSquadRows } from '../../../src/shared/bots/bot-squad-layout'
import {
  botSquadEntryId,
  squadIdForEntryKey,
  type BotSquad,
  type BotSquadFold
} from '../../../src/shared/bots/bot-squads'
import type { Section, WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'
import { mobileBotSquadFoldKey } from './bot-squad-fold-store'
import type { ListedHostBots } from './host-bot-listing'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

export type DrawnBotEntry = {
  hostKey: string
  /** Set on depth-1 entries rendered inside a Squad so the phone cap always retains the Squad header. */
  parentSquadKey?: string
  entry:
    | {
        kind: 'bot'
        bot: { name: string; paused: boolean; sidebarOrder?: unknown; createdAt?: unknown }
      }
    | { kind: 'group'; group: { name: string; sidebarOrder?: unknown; createdAt?: unknown } }
  items: WorkspaceListItem[]
  preview?: NonNullable<Section['botPreview']>[number]
  activity: BotSidebarEntryActivity
  live: boolean
}

/** Arranges Mobile's drawn bot/group entries under collapsible Squad headers when squads exist. */
export function buildMobileBotEntryRows(
  arranged: readonly DrawnBotEntry[],
  squads: readonly BotSquad[],
  view: ListedHostBots['view'],
  pairedHostId: string,
  squadFolds: Readonly<Record<string, BotSquadFold>>,
  now: number = Date.now(),
  revealSquads: readonly BotSquad[] = [],
  section: 'active' | 'paused' = 'active'
): { entry: DrawnBotEntry; items: WorkspaceListItem[] }[] {
  if (squads.length === 0) {
    return arranged.map((entry, index) => {
      const revealSquadId =
        revealSquads.length > 0 ? squadIdForEntryKey(revealSquads, entry.hostKey) : null
      const botSquadReveal = revealSquadId
        ? {
            hostKey: pairedHostId,
            squadId: revealSquadId,
            paused: entry.entry.kind === 'bot' && entry.entry.bot.paused
          }
        : undefined
      return {
        entry,
        items: entry.items.map((item, at) => ({
          row: item.row,
          view: {
            ...item.view,
            ...(index > 0 && at === 0 ? { botDivider: true as const } : {}),
            ...(botSquadReveal ? { botSquadReveal } : {})
          }
        }))
      }
    })
  }
  const drawnByKey = new Map(arranged.map((entry) => [entry.hostKey, entry]))
  const sidebarEntries = arranged.map((item) =>
    item.entry.kind === 'bot'
      ? { kind: 'bot' as const, id: item.hostKey, bot: item.entry.bot, home: item }
      : { kind: 'group' as const, id: item.hostKey, group: item.entry.group, home: item }
  )
  const needsYouCountOf = (drawn: DrawnBotEntry): number =>
    drawn.preview
      ? mobileBotRowNeedsYou(drawn.preview.needs.line, drawn.preview.needs.agents, now)
      : 0
  const displayRows = buildBotSidebarSquadRows({
    entries: sidebarEntries,
    squads,
    view,
    activityOf: (entry) => ({
      ...entry.home.activity,
      signal: needsYouCountOf(entry.home) > 0 ? 'attention' : entry.home.activity.signal
    }),
    factsOf: (entry) => {
      const preview = entry.home.preview
      if (!preview) {
        return null
      }
      return needsYouCountOf(entry.home) > 0 ? { ...preview, attention: true } : preview
    },
    isFolded: (squadId) => squadFolds[mobileBotSquadFoldKey(pairedHostId, squadId)] === 'folded',
    hideEmptySquads: true
  })
  const fallbackAnchor = arranged[0]?.items[0]?.row
  const result: { entry: DrawnBotEntry; items: WorkspaceListItem[] }[] = []
  for (const row of displayRows) {
    const index = result.length
    if (row.kind === 'squad') {
      const anchor =
        row.members[0]?.home.items[0]?.row ?? row.linkedGroup?.home.items[0]?.row ?? fallbackAnchor
      if (!anchor) {
        continue
      }
      // Match MobileBotsSectionHeader by summing each member's Needs-you count (including itemsNeedingYou).
      const memberNeedsYou = row.members.reduce(
        (sum, member) => sum + needsYouCountOf(member.home),
        0
      )
      const attentionCount = Math.max(row.summary.attentionCount, memberNeedsYou)
      const squadHeaderItem: WorkspaceListItem = {
        row: anchor,
        view: {
          sectionListKey: `bot-squad:${pairedHostId}:${row.squad.id}${section === 'paused' ? ':paused' : ''}`,
          ...(index > 0 ? { botDivider: true as const } : {}),
          botSquad: {
            squadId: row.squad.id,
            hostKey: pairedHostId,
            name: row.squad.name,
            folded: row.folded,
            memberCount: row.summary.memberCount,
            workingCount: row.summary.workingCount,
            attentionCount,
            unreadCount: row.summary.unreadCount
          }
        }
      }
      const syntheticEntry: DrawnBotEntry = {
        hostKey: row.id,
        entry: { kind: 'group', group: { name: row.squad.name } },
        items: [squadHeaderItem],
        live: row.summary.workingCount > 0 || attentionCount > 0,
        activity: {
          asleep: false,
          signal: attentionCount > 0 ? 'attention' : null,
          activityAt: row.squad.createdAt
        }
      }
      result.push({ entry: syntheticEntry, items: [squadHeaderItem] })
      continue
    }
    const drawn = drawnByKey.get(row.id)
    if (!drawn) {
      continue
    }
    result.push({
      entry:
        row.depth === 1 && row.squadId
          ? { ...drawn, parentSquadKey: botSquadEntryId(row.squadId) }
          : drawn,
      items: drawn.items.map((item, at) => ({
        row: item.row,
        view: {
          ...item.view,
          ...(index > 0 && at === 0 && row.depth === 0 ? { botDivider: true as const } : {}),
          ...(row.depth === 1 ? { projectGroupDepth: (item.view.projectGroupDepth ?? 0) + 1 } : {})
        }
      }))
    })
  }
  return result
}
