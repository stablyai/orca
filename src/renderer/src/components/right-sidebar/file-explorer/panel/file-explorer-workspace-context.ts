import { createContext, useContext } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

type FileExplorerWorkspaceScope = {
  worktreeId: string | null
  placementWorkspaceId: string | null
  hostId?: ExecutionHostId
}

export const FileExplorerWorkspaceContext = createContext<FileExplorerWorkspaceScope | null>(null)

export function useFileExplorerWorkspaceScope(): FileExplorerWorkspaceScope | null {
  return useContext(FileExplorerWorkspaceContext)
}

export function resolveExplorerPlacementWorkspaceId(
  worktreeId: string | null | undefined,
  placementWorkspaceId: string | null | undefined
): string | undefined {
  return placementWorkspaceId && placementWorkspaceId !== worktreeId
    ? placementWorkspaceId
    : undefined
}
