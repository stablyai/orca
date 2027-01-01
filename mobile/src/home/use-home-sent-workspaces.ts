import { dismissSentWorkspace, useSentWorkspaces } from '../new-workspace/sent/sent-workspaces'

/** What Home's tray lists. */
export const useHomeSentWorkspaces = () => ({
  sent: useSentWorkspaces(),
  onDismiss: dismissSentWorkspace
})
