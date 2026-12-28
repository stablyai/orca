import { botFolderHandoffKeys, pendingBotFolderFolds } from '#shared/bots/folders/bot-folder-mirror'
import { isWholeListGroupKey } from '#shared/sidebar-list/sections/group-keys'
import { pickBotChatFoldsForClaims } from '#shared/ui-chrome/bot-fold-carryover'
import {
  MAIN_WINDOW_KEY,
  type WindowClaim,
  type WindowFolds
} from '#shared/window-ownership/window-claims'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'

// A late receiver can recognize an already-completed transfer after its payload is reclaimed.
const handoffSession = crypto.randomUUID()
let nextHandoff = 0

/** What a window has folded; main keeps its bot folders' folds with the folders. */
export function readWindowFolds(
  windowKey: string,
  nativeSettings: NativeSettingsProjection | null
): WindowFolds {
  const main = windowKey === MAIN_WINDOW_KEY ? nativeSettings?.getUI() : undefined
  const secondary = main ? undefined : appWindowList.ui.get(windowKey)
  const ui = main ?? secondary
  return {
    collapsedGroups: [
      ...(ui?.collapsedGroups ?? []),
      ...botFolderHandoffKeys(main?.botSidebarFolders)
    ],
    ...(windowKey === MAIN_WINDOW_KEY && {
      botFolderHandoffId: `${handoffSession}:${++nextHandoff}`
    }),
    ...(secondary?.botFolderOrigins && { botFolderOrigins: secondary.botFolderOrigins }),
    ...(main && { pendingBotFolderFolds: pendingBotFolderFolds(main.botSidebarFolders) }),
    botChatFolds: ui?.botChatFolds ?? {}
  }
}

/** What a new window starts with folded: its items arrive as they were, but no whole list folded. */
export function foldsForNewWindow(
  claims: readonly WindowClaim[],
  sourceOf: (claim: WindowClaim) => string,
  foldsOf: (windowKey: string) => WindowFolds
): WindowFolds {
  const moving = claims.filter(({ kind }) => kind !== 'group')
  const moved = [...Map.groupBy(moving, sourceOf)].map(([windowKey, left]) => {
    const { collapsedGroups, botChatFolds } = foldsOf(windowKey)
    return { collapsedGroups, botChatFolds: pickBotChatFoldsForClaims(botChatFolds, left) }
  })
  return {
    collapsedGroups: [...new Set(moved.flatMap(({ collapsedGroups }) => collapsedGroups))].filter(
      (key) => !isWholeListGroupKey(key)
    ),
    botChatFolds: Object.assign({}, ...moved.map(({ botChatFolds }) => botChatFolds))
  }
}
