import { botFolderFoldKey } from '../../../shared/bots/bot-folder-mirror'
import { isWholeListGroupKey } from '../../../shared/sidebar-list/sections/group-keys'
import { pickBotChatFoldsForClaims } from '../../../shared/ui-chrome/bot-fold-carryover'
import {
  MAIN_WINDOW_KEY,
  type WindowClaim,
  type WindowFolds
} from '../../../shared/window-ownership/window-claims'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'

/** What a window has folded; main keeps its bot folders' folds with the folders. */
export function readWindowFolds(
  windowKey: string,
  nativeSettings: NativeSettingsProjection | null
): WindowFolds {
  const main = windowKey === MAIN_WINDOW_KEY
  const ui = main ? nativeSettings?.getUI() : appWindowList.ui.get(windowKey)
  const folders = main ? (nativeSettings?.getUI().botSidebarFolders?.folders ?? []) : []
  return {
    collapsedGroups: [
      ...(ui?.collapsedGroups ?? []),
      ...folders.flatMap(({ id, folded }) => (folded ? [botFolderFoldKey(id)] : []))
    ],
    botChatFolds: ui?.botChatFolds ?? {}
  }
}

/** What a new window starts with folded: its items arrive as they were, but no whole list folded. */
export function foldsForNewWindow(
  claims: readonly WindowClaim[],
  foldsAt: (claim: WindowClaim) => WindowFolds
): WindowFolds {
  const moved = claims.flatMap((claim) =>
    claim.kind === 'group' ? [] : [{ claim, folds: foldsAt(claim) }]
  )
  return {
    collapsedGroups: [...new Set(moved.flatMap(({ folds }) => folds.collapsedGroups))].filter(
      (key) => !isWholeListGroupKey(key)
    ),
    botChatFolds: Object.assign(
      {},
      ...moved.map(({ claim, folds }) => pickBotChatFoldsForClaims(folds.botChatFolds, [claim]))
    )
  }
}
