import { sendToOtherAppRendererWindows } from '../../window/app-window-routing'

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
  sendToOtherAppRendererWindows(senderId, 'gh:workItemMutated', payload)
}

export function parseGitHubWorkItemMutation(value: unknown): GitHubWorkItemMutation | null {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('repoPath' in value) ||
    typeof value.repoPath !== 'string' ||
    !('type' in value) ||
    (value.type !== 'issue' && value.type !== 'pr') ||
    !('number' in value) ||
    typeof value.number !== 'number'
  ) {
    return null
  }
  const repoId = 'repoId' in value && typeof value.repoId === 'string' ? value.repoId : undefined
  return {
    repoPath: value.repoPath,
    ...(repoId ? { repoId } : {}),
    type: value.type,
    number: value.number
  }
}
