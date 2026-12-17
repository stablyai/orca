import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { useWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import type { TerminalPaneController } from '../controller/use-terminal-pane-controller'
import { TerminalPromptQueueDock } from './TerminalPromptQueueDock'

/** One queue dock per terminal leaf of this tab. The queues run on this desktop's own host, so a
 *  workspace a paired server owns shows none yet; a leaf showing Chat UI keeps its own composer. */
export function TerminalPromptQueuePortals({
  controller
}: {
  controller: TerminalPaneController
}): React.JSX.Element | null {
  const { managedPanes, tabId, effectiveChatViewMode, chatPane, worktreeId } = controller
  const ownerEnvironmentId = useWorkspaceRuntimeEnvironmentId(worktreeId)
  if (ownerEnvironmentId !== null) {
    return null
  }
  return (
    <>
      {managedPanes.map((pane) =>
        effectiveChatViewMode && chatPane?.leafId === pane.leafId ? null : (
          <TerminalPromptQueueDock
            key={pane.leafId}
            paneKey={makePaneKey(tabId, pane.leafId)}
            container={pane.container}
            focusTerminal={() => pane.terminal.focus()}
          />
        )
      )}
    </>
  )
}
