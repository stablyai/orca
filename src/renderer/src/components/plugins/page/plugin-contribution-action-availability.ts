import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { isWorkspaceScopedPluginContext } from '../../../../../shared/plugins/contributions/plugin-command-contribution'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import type { AppState } from '@/store/types'

/** Only these statuses back the Adds rows with Orca's live registrations, so a "try it" does what it says. */
export function isPluginContributionLive(
  plugin: PluginHostListEntry | null
): plugin is PluginHostListEntry {
  return (
    plugin?.status === 'running' || plugin?.status === 'idle' || plugin?.status === 'restarting'
  )
}

export function pluginCommandUnavailableReason(
  command: { context?: string },
  activeWorktreeId: string | null,
  t: Translate = translate
): string | null {
  if (isWorkspaceScopedPluginContext(command.context) && !activeWorktreeId) {
    return t(
      'auto.components.settings.PluginContributionActionCommand.needsWorkspace',
      'Needs an open workspace'
    )
  }
  return null
}

/** The right sidebar paints only over an open workspace, so leaving Settings must land on one. */
export function pluginPanelUnavailableReason(
  state: Pick<
    AppState,
    | 'previousViewBeforeSettings'
    | 'activeWorktreeId'
    | 'activePendingCreationId'
    | 'pendingWorktreeCreations'
  >
): string | null {
  const workspace = {
    activeView: state.previousViewBeforeSettings,
    activeWorktreeId: state.activeWorktreeId,
    activePendingCreationId: state.activePendingCreationId,
    pendingWorktreeCreations: state.pendingWorktreeCreations
  }
  if (!state.activeWorktreeId || !selectWorkspaceShown(workspace, state.activeWorktreeId)) {
    return translate(
      'auto.components.settings.PluginContributionActionPanel.needsWorkspace',
      'Needs an open workspace'
    )
  }
  return null
}
