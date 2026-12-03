import { sendToOtherFullWindows } from '../../window/app-window-routing'

export type GitHubWorkItemMutation = {
  repoPath: string
  repoId?: string
  type: 'issue' | 'pr'
  number: number
}

export function broadcastGitHubWorkItemMutation(
  payload: GitHubWorkItemMutation,
  senderId?: number
): void {
  sendToOtherFullWindows(senderId, 'gh:workItemMutated', payload)
}
