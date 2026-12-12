import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { replacedPaneBindingState } from '../../../persistence/loading-store/terminal-bindings/replaced-pane-binding'
import type { Store } from '../../../persistence/loading-store/store'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export function savedAgentPaneRestartRefusal(
  store: Partial<Pick<Store, 'getWorkspaceSession'>> | null | undefined,
  pty: RuntimePtyWorktreeRecord,
  recorded: { paneKey: string | null; tabId: string | null }
): 'saved_layout_differs' | null {
  const leafId = parsePaneKey(recorded.paneKey ?? '')?.leafId
  const saved = store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
  return saved !== undefined &&
    recorded.tabId !== null &&
    leafId !== undefined &&
    replacedPaneBindingState(saved, {
      worktreeId: pty.worktreeId,
      tabId: recorded.tabId,
      leafId,
      ptyId: pty.ptyId
    }) === 'taken'
    ? 'saved_layout_differs'
    : null
}
