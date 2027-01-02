import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type AddRepoDialogStep = 'add' | 'clone' | 'remote' | 'server-path' | 'create' | 'nested'

export type AddProjectMenuAction = 'browse' | 'clone' | 'create' | 'server-ssh'

export type AddRepoDialogEntryRequest =
  | {
      id: number
      kind: 'clone' | 'create' | 'browse-runtime' | 'server-ssh'
      hostId: ExecutionHostId | null
      /** Clone only: prefills the URL. */
      cloneUrl?: string
    }
  | {
      id: number
      kind: 'picked-local-paths'
      paths: readonly string[]
      hostId: ExecutionHostId
    }

export function defaultProjectGroupNameForPath(path: string): string {
  return (
    path
      .replace(/[\\/]+$/g, '')
      .split(/[\\/]/)
      .findLast(Boolean) ?? path
  )
}

export function createNestedRepoScanId(): string {
  return `nested-repo-scan-${Date.now()}-${Math.random().toString(36).slice(2)}`
}
