export type EditorFileDropDestination = {
  worktreeId: string
  /** When omitted, the store chooses this workspace's default editor destination. */
  groupId?: string
}

export type MarkdownPreviewDrop = {
  readonly runtimeEnvironmentId: string | null
  readonly expectedExecutionHostId: 'local' | `ssh:${string}`
  readonly expectedSshConnectionGeneration?: number
  readonly isCurrent: () => boolean
}
