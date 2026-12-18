import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { recordCollapsedGroupChanges } from '@/store/slices/ui/collapsed-group-toggle'
import {
  BOT_GROUP_OPEN_KEY_PREFIX,
  getBotGroupOpenKey
} from '../../../../shared/sidebar-list/sections/group-keys'
import {
  botSidebarGroupToUnfold,
  type BotSidebarListRow
} from '../../../../shared/bots/bot-sidebar-group-rows'

// The open group rides in the sidebar's saved folds, so it survives a restart as Projects' folds do.

let readFolds: ReadonlySet<string> | null = null
let readOpenId: string | null = null

/** The Bots section's one unfolded group, by entry key; null while every group is folded. */
export function selectOpenBotGroupId(state: {
  collapsedGroups: ReadonlySet<string>
}): string | null {
  // Every fold change replaces the set, so one scan per change serves every store read.
  if (state.collapsedGroups !== readFolds) {
    readFolds = state.collapsedGroups
    readOpenId = null
    for (const key of state.collapsedGroups) {
      if (key.startsWith(BOT_GROUP_OPEN_KEY_PREFIX)) {
        readOpenId = key.slice(BOT_GROUP_OPEN_KEY_PREFIX.length)
        break
      }
    }
  }
  return readOpenId
}

/** Unfolds `groupId` and folds whichever group was open; null folds every group. */
export function setOpenBotGroup(groupId: string | null): void {
  const { collapsedGroups } = useAppStore.getState()
  const wanted = groupId === null ? null : getBotGroupOpenKey(groupId)
  const stale = [...collapsedGroups].filter(
    (key) => key.startsWith(BOT_GROUP_OPEN_KEY_PREFIX) && key !== wanted
  )
  if (stale.length === 0 && (wanted === null || collapsedGroups.has(wanted))) {
    return
  }
  const next = new Set(collapsedGroups)
  for (const key of stale) {
    next.delete(key)
  }
  if (wanted !== null) {
    next.add(wanted)
  }
  appStoreActions.setCollapsedGroups(
    recordCollapsedGroupChanges(collapsedGroups, next, wanted === null ? stale : [...stale, wanted])
  )
}

/** The one place a group unfolds or folds from its row: today its fold strip calls it. */
export function toggleBotGroupOpen(groupId: string): void {
  setOpenBotGroup(selectOpenBotGroupId(useAppStore.getState()) === groupId ? null : groupId)
}

/** Unfolds the group a bot lists under when it is hidden in a folded one, so a reveal has its row. */
export function unfoldBotGroupHolding<B, G, W>(
  rows: readonly BotSidebarListRow<B, G, W>[],
  entryKey: string
): void {
  const groupId = botSidebarGroupToUnfold(rows, entryKey)
  if (groupId !== null) {
    setOpenBotGroup(groupId)
  }
}
