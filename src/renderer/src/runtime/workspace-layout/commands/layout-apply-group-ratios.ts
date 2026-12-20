import { translateGroupRatioIntents } from '../../../../../shared/workspace-layout/client-views/workspace-layout-client-command'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WindowLayoutCommand } from './layout-apply-send'
import { layoutFrameWorkspace } from '../frames/layout-frame-workspaces'

export function translateLocalGroupRatios(
  worktreeId: string,
  command: WindowLayoutCommand,
  groups: readonly { id: string }[] | undefined
): WindowLayoutCommand {
  return translateDrawnGroupRatios(command, layoutFrameWorkspace(worktreeId), groups)
}

/** Hidden groups collapse the drawn tree; main still addresses the published tree. */
export function translateDrawnGroupRatios(
  command: WindowLayoutCommand,
  published: PublishedWorkspaceLayout | undefined,
  groups: readonly { id: string }[] | undefined
): WindowLayoutCommand {
  if (command.type !== 'setGroupRatios' || !published?.groupLayout || !groups) {
    return command
  }
  const visibleGroupIds = new Set(groups.map((group) => group.id))
  if (published.groups.every((group) => visibleGroupIds.has(group.id))) {
    return command
  }
  const ratios = translateGroupRatioIntents(published.groupLayout, visibleGroupIds, command.ratios)
  return ratios ? { ...command, ratios } : command
}
