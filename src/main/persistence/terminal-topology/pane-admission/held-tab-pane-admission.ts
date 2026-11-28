// COMPAT(layout-owner): an older desktop's terminal.create naming a tab main holds; remove once no supported client (phone or older desktop) speaks session.tabs.
import { translateTerminalCreate } from '../../../../shared/workspace-layout/old-client/old-client-method-translation'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { TerminalPaneAdmission } from './terminal-pane-admission'

/** A new pane in a tab main holds splits beside its last pane (a create would write nothing); a pane
 *  id another tab holds, or a tab that is not a terminal, refuses. Null: not a held tab. */
export function intoHeldTab(
  layout: WorkspaceLayoutModel,
  admission: CommandOf<'createTerminalTab'> & { tabId: string; leafId: string }
): TerminalPaneAdmission | LayoutRefusalCode | null {
  const held = layout.workspaces[admission.workspace]?.tabs.some(
    (tab) => tab.id === admission.tabId || tab.entityId === admission.tabId
  )
  if (!held) {
    return null
  }
  const translation = translateTerminalCreate(layout, admission.workspace, admission)
  if (!translation.ok) {
    return translation.code === 'pane_not_found' ? translation.code : 'invalid_params'
  }
  const command = translation.commands[0]
  return command?.type === 'splitPane' && command.newLeafId
    ? { ...command, newLeafId: command.newLeafId }
    : null
}
