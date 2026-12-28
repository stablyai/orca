import { BOT_FOLDER_FOLD_PREFIX, botFolderFoldKey } from '#shared/bots/folders/bot-folder-mirror'
import { isWholeListGroupKey } from '#shared/sidebar-list/sections/group-keys'
import { pickBotChatFoldsForClaims } from '#shared/ui-chrome/bot-fold-carryover'
import {
  MAIN_WINDOW_KEY,
  type WindowClaim,
  type WindowFolds
} from '#shared/window-ownership/window-claims'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'

/** What a window has folded; main keeps its bot folders' folds with the folders. */
export function readWindowFolds(
  windowKey: string,
  nativeSettings: NativeSettingsProjection | null,
  liveBotFolderFolds?: readonly string[]
): WindowFolds {
  const main = windowKey === MAIN_WINDOW_KEY ? nativeSettings?.getUI() : undefined
  const ui = main ?? appWindowList.ui.get(windowKey)
  const groups = ui?.collapsedGroups ?? []
  const folders =
    liveBotFolderFolds ??
    main?.botSidebarFolders?.folders.flatMap(({ id, folded }) =>
      folded ? [botFolderFoldKey(id)] : []
    ) ??
    []
  return {
    collapsedGroups:
      windowKey === MAIN_WINDOW_KEY
        ? [...groups.filter((key) => !key.startsWith(BOT_FOLDER_FOLD_PREFIX)), ...folders]
        : [...groups],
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
