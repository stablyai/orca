import type { GroupSide } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { TabSplit } from '../../../../shared/workspace-layout/tab-groups/tab-split-placement'
import type { TabContentType } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** The opens `--split` places: a terminal, a file or a chat. */
export type SplitTabOpen = Extract<
  WindowLayoutCommand,
  { type: 'createTerminalTab' | 'openEditorTab' | 'openAgentSessionTab' }
>

export function splitTabKind(tab: SplitTabOpen): TabContentType {
  if (tab.type === 'openEditorTab') {
    return tab.contentType
  }
  return tab.type === 'createTerminalTab' ? 'terminal' : 'agent-session'
}

/** The split a request asks for; refused, before anything opens, on a host no Orca window draws. */
export function requestedTabSplit(
  runtime: Pick<OrcaRuntimeService, 'isAuthoritativeWindowLive'>,
  { split, callerPaneKey }: { split?: GroupSide; callerPaneKey?: string }
): TabSplit | undefined {
  if (!split) {
    return undefined
  }
  if (!runtime.isAuthoritativeWindowLive(null)) {
    throw Object.assign(
      new Error(
        'Opening a tab in a split pane needs an Orca desktop window on this host. Nothing was opened; omit --split to open a plain tab.'
      ),
      { code: 'invalid_argument' }
    )
  }
  return { direction: split, ...(callerPaneKey ? { callerPaneKey } : {}) }
}
