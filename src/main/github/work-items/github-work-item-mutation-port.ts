import type { GitHubWorkItemMutation } from '../../ipc/source-control/github-work-item-mutation-events'

export type GitHubWorkItemMutationBroadcaster = (
  payload: GitHubWorkItemMutation,
  senderId?: number
) => void

const headless: GitHubWorkItemMutationBroadcaster = () => {}

let current: GitHubWorkItemMutationBroadcaster = headless

export function setGitHubWorkItemMutationPort(
  broadcaster: GitHubWorkItemMutationBroadcaster | null
): void {
  current = broadcaster ?? headless
}

export function broadcastGitHubWorkItemMutation(
  payload: GitHubWorkItemMutation,
  senderId?: number
): void {
  current(payload, senderId)
}
