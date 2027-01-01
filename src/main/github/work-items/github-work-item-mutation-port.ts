export type GitHubWorkItemMutation = {
  repoPath: string
  repoId?: string
  type: 'issue' | 'pr'
  number: number
}

type GitHubWorkItemMutationBroadcaster = (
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
