import { isFloatingWorkspaceWorktreeId } from '../session/floating-workspace'
import { useOptionalRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { MobileTaskFolderReview } from './MobileTaskFolderReview'
import { parseWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { MobileFolderSourceControlPanel } from './folder/MobileFolderSourceControlPanel'
import {
  MobileSourceControlPanel,
  type MobileSourceControlPanelProps
} from './MobileSourceControlPanel'

/** Source Control for the workspace a route or dock names: a folder workspace lists its attached worktrees. */
export function MobileSourceControlRoutePanel(props: MobileSourceControlPanelProps) {
  const taskFolders = useOptionalRouteCapability('mobile.task-folders.v1')
  if (parseWorkspaceKey(props.worktreeId)?.type === 'folder') {
    return (
      <MobileFolderSourceControlPanel
        // One folder per mount: its creates' late answers can't reach another folder's screen.
        key={`${props.hostId}\0${props.worktreeId}`}
        hostId={props.hostId}
        folderWorktreeId={props.worktreeId}
        name={props.name ?? ''}
        embedded={props.embedded ?? false}
        onRequestClose={props.onRequestClose}
      />
    )
  }
  if (taskFolders && !isFloatingWorkspaceWorktreeId(props.worktreeId)) {
    return (
      <MobileTaskFolderReview key={JSON.stringify([props.hostId, props.worktreeId])} {...props} />
    )
  }
  return <MobileSourceControlPanel {...props} />
}
