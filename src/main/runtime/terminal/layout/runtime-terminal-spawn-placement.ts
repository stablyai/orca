import type { TerminalPanePlacement } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-placement'
import type { TerminalPaneSplitDirection } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { RuntimeTerminalPresentation } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'

/** Use requested/first group; revealed tabs honor user names, background worker tabs keep live titles. */
export function newTabIn(opts: {
  viewMode?: 'terminal' | 'chat'
  targetGroupId?: string
  title?: string
  presentation?: RuntimeTerminalPresentation
  saveTitle?: true
  customTerminalAgentId?: string
}): {
  placement: TerminalPanePlacement
  groupId?: string
} {
  const { viewMode, targetGroupId, customTerminalAgentId } = opts
  const title =
    opts.presentation === 'background' && !opts.saveTitle && !customTerminalAgentId
      ? undefined
      : opts.title
  const row = {
    ...(customTerminalAgentId ? { viewMode: 'terminal' as const } : viewMode ? { viewMode } : {}),
    ...(title ? { customTitle: title } : {}),
    ...(customTerminalAgentId ? { customTerminalAgentId } : {})
  }
  return {
    placement:
      viewMode || title || customTerminalAgentId ? { kind: 'new-tab', row } : { kind: 'new-tab' },
    ...(targetGroupId ? { groupId: targetGroupId } : {})
  }
}

export function runtimeSplitPlacement(
  parentLeafId: string,
  direction: TerminalPaneSplitDirection
): TerminalPanePlacement {
  return { kind: 'split', parentLeafId, direction }
}
