import type { TabSplit } from '../../../../shared/workspace-layout/tab-groups/tab-split-placement'
import type { TabContentType } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AgentLaunchParams } from '../../../../shared/rpc-contract/agent-launch/agent-launch-params'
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

/** The split a request asks for; refused, before anything opens, for a new workspace and on a host
 *  no Orca window draws. */
export function requestedTabSplit(
  runtime: Pick<OrcaRuntimeService, 'isAuthoritativeWindowLive'>,
  {
    split,
    callerPaneKey,
    target
  }: Partial<Pick<AgentLaunchParams, 'split' | 'callerPaneKey' | 'target'>>
): TabSplit | undefined {
  if (!split) {
    return undefined
  }
  let refusal: string | undefined
  if (target && target.kind !== 'existing') {
    refusal =
      'A new workspace has no pane to open a split beside. Nothing was created; omit the split.'
  } else if (!runtime.isAuthoritativeWindowLive(null)) {
    refusal =
      'Opening a tab in a split pane needs an Orca desktop window on this host. Nothing was opened; omit --split to open a plain tab.'
  }
  if (refusal) {
    throw Object.assign(new Error(refusal), { code: 'invalid_argument' })
  }
  return { direction: split, ...(callerPaneKey ? { callerPaneKey } : {}) }
}
