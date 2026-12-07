import { getBotSidebarListRows } from '../../../src/shared/bots/bot-sidebar-group-rows'
import {
  BOT_GROUP_OPEN_KEY_PREFIX,
  getBotGroupOpenKey
} from '../../../src/shared/sidebar-list/sections/group-keys'
import type { DrawnBotEntry } from './host-bot-drawn-entry'
import type { WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'
import { botGroupFoldChildKey, botGroupFoldRows } from './bot-group-fold-rows'

export function findOpenBotGroupId(collapsedGroups: ReadonlySet<string>): string | null {
  for (const key of collapsedGroups) {
    if (key.startsWith(BOT_GROUP_OPEN_KEY_PREFIX)) {
      return key.slice(BOT_GROUP_OPEN_KEY_PREFIX.length)
    }
  }
  return null
}

export function botGroupOpenToggleKeys(
  collapsedGroups: ReadonlySet<string>,
  groupEntryKey: string
): string[] {
  const wanted = getBotGroupOpenKey(groupEntryKey)
  const stale = [...collapsedGroups].filter(
    (key) => key.startsWith(BOT_GROUP_OPEN_KEY_PREFIX) && key !== wanted
  )
  return [...stale, wanted]
}

/**
 * The Bots list as the desktop folds it: every group, the open one's members under it, then the
 * bots in no listed group. A member lists only under its group. The open group is the desktop's,
 * read from the same saved folds, so the phone and the computer show the same one.
 */
export function foldHostBotGroups(
  arranged: readonly DrawnBotEntry[],
  collapsedGroups: ReadonlySet<string>,
  closedThreads?: ReadonlySet<string>
): DrawnBotEntry[] {
  const openGroup = findOpenBotGroupId(collapsedGroups)
  const rows = getBotSidebarListRows(
    arranged.map((drawn) =>
      drawn.entry.kind === 'group'
        ? { kind: 'group' as const, id: drawn.key, group: drawn, home: null }
        : { kind: 'bot' as const, id: drawn.key, bot: drawn, home: null }
    ),
    (group) => (group.entry.kind === 'group' ? group.entry.memberKeys : []),
    openGroup
  )
  return rows.map((row) =>
    row.kind === 'bot'
      ? row.bot
      : groupBlock(
          row.group,
          row.members.map((member) => member.bot),
          row.id === openGroup,
          closedThreads
        )
  )
}

/** A group's row with its fold, then its members' rows while it is open; a member's work keeps it shown. */
function groupBlock(
  group: DrawnBotEntry,
  members: readonly DrawnBotEntry[],
  open: boolean,
  closedThreads: ReadonlySet<string> | undefined
): DrawnBotEntry {
  const [head] = group.items
  if (!head) {
    return group
  }
  const facts = head.view.botGroupFacts
  if (!facts && members.length === 0) {
    return group
  }
  const fold = { key: group.key, open, count: members.length }
  const groupItems: WorkspaceListItem[] =
    open && facts
      ? botGroupFoldRows(facts.group, closedThreads, facts.itemsNeedingYou).map((child) => ({
          row: { ...head.row, isActive: false },
          view: {
            sectionListKey: botGroupFoldChildKey(group.key, child),
            dimmed: head.view.dimmed,
            botGroupChild: { child, groupId: facts.group.id, executionHost: facts.host?.id }
          }
        }))
      : []
  const memberItems = open
    ? members.flatMap(({ key, items: [item] }) =>
        item
          ? [
              {
                row: item.row,
                view: {
                  ...item.view,
                  sectionListKey: JSON.stringify(['group-member', group.key, key]),
                  botGroupMember: true as const,
                  ...(head.view.dimmed ? { dimmed: true as const } : {})
                }
              }
            ]
          : []
      )
    : []
  return {
    ...group,
    items: [
      { row: head.row, view: { ...head.view, botGroupFold: fold } },
      ...groupItems,
      ...memberItems
    ],
    live: group.live || members.some((member) => member.live),
    activity: {
      ...group.activity,
      signal: members.some((member) => member.activity.signal === 'attention')
        ? 'attention'
        : group.activity.signal
    }
  }
}
