import { TabWindowMenuItems } from '@/components/tab-bar/pane-actions/TabWindowMenuItems'
import { useTabWindowMenuModel } from '@/components/tab-bar/pane-actions/tab-window-menu-model'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultOriginalPaneTarget } from '../session-actions/ai-vault-original-pane'
import {
  readAiVaultSessionWindowTab,
  type AiVaultSessionWindowTab
} from '../session-actions/ai-vault-session-window-tab'

type MenuKind = 'context' | 'dropdown'

/** Move to New Window / Move to Window for the tab an open session is drawn in. */
export function AiVaultSessionWindowMenuItems({
  session,
  originalPaneTarget,
  menuKind
}: {
  session: AiVaultSession
  originalPaneTarget: AiVaultOriginalPaneTarget | null
  menuKind: MenuKind
}): React.JSX.Element | null {
  const windowTab = readAiVaultSessionWindowTab(session, originalPaneTarget)
  return windowTab ? <SessionTabWindowMenuItems windowTab={windowTab} menuKind={menuKind} /> : null
}

function SessionTabWindowMenuItems({
  windowTab,
  menuKind
}: {
  windowTab: AiVaultSessionWindowTab
  menuKind: MenuKind
}): React.JSX.Element | null {
  const model = useTabWindowMenuModel({
    worktreeId: windowTab.worktreeId,
    tabId: windowTab.tabId,
    groupId: windowTab.groupId,
    scope: 'tab'
  })
  return model ? <TabWindowMenuItems model={model} menuKind={menuKind} /> : null
}
