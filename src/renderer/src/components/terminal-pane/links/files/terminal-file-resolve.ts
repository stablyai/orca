import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { isSshWorkspaceGrantRefusal } from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import type { TerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import {
  CLIENT_LOCAL_FILE_TARGET,
  hostGrantedEditorFields,
  resolveHostWorkspaceFile,
  type HostWorkspaceFile
} from '../../host-files/terminal-host-workspace-file'

export type ResolvedTerminalOpenState = {
  worktreeId: string
  worktreePath: string
  mappedFilePath: string
  fileContext: TerminalFileContext
  hostWorkspaceFile: HostWorkspaceFile | null
  hostGrant: ReturnType<typeof hostGrantedEditorFields> | null
  clientLocal: boolean
  statResult: { isDirectory: boolean; escapesWorktree: boolean }
}

export type ResolveTerminalFileDeps = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId?: string | null
  terminalHandle?: string | null
  relativeLinkPath?: string | null
  relativeLinkCwd?: string | null
  hostFileOnly?: boolean
  existenceOnly?: true
  allowOutsideDirectory?: true
}

type LiveCwdLinkFields = Pick<
  ResolveTerminalFileDeps,
  | 'worktreeId'
  | 'worktreePath'
  | 'runtimeEnvironmentId'
  | 'relativeLinkPath'
  | 'terminalHandle'
  | 'relativeLinkCwd'
>

export type LiveCwdLink = LiveCwdLinkFields & { relativeLinkPath: string; terminalHandle: string }

/** A relative link in a paired terminal, whose host knows the terminal's current folder. */
export function isLiveCwdLink<T extends LiveCwdLinkFields>(deps: T): deps is T & LiveCwdLink {
  return Boolean(deps.relativeLinkPath && deps.runtimeEnvironmentId && deps.terminalHandle)
}

/** Resolve or stat a terminal file path; paired relative links check the terminal's live cwd first. */
export async function resolveOrStatTerminalFile(
  fileContext: TerminalFileContext,
  worktreeId: string,
  worktreePath: string,
  mappedFilePath: string,
  deps: ResolveTerminalFileDeps,
  openWithSystemDefault: boolean,
  isCurrentRequest: () => boolean
): Promise<ResolvedTerminalOpenState | null> {
  const fromOwner = (
    owner: NonNullable<Awaited<ReturnType<typeof resolveHostWorkspaceFile>>>
  ): ResolvedTerminalOpenState => {
    if (owner.kind === 'grant' || (owner.kind === 'exists' && deps.existenceOnly)) {
      return {
        worktreeId,
        worktreePath,
        mappedFilePath: owner.absolutePath,
        fileContext,
        hostWorkspaceFile: null,
        hostGrant: owner.kind === 'grant' ? hostGrantedEditorFields(owner) : null,
        clientLocal: false,
        statResult: { isDirectory: owner.isDirectory, escapesWorktree: true }
      }
    }
    if (owner.kind === 'client') {
      return {
        worktreeId,
        worktreePath,
        mappedFilePath,
        fileContext: { ...fileContext, target: CLIENT_LOCAL_FILE_TARGET, connectionId: undefined },
        hostWorkspaceFile: null,
        hostGrant: null,
        clientLocal: true,
        statResult: { isDirectory: owner.isDirectory, escapesWorktree: false }
      }
    }
    if (owner.kind === 'host') {
      return {
        worktreeId: owner.worktreeId,
        worktreePath: owner.worktreePath,
        mappedFilePath: owner.absolutePath,
        fileContext: {
          ...fileContext,
          worktreeId: owner.worktreeId,
          worktreePath: owner.worktreePath
        },
        hostWorkspaceFile: owner,
        hostGrant: null,
        clientLocal: false,
        statResult: { isDirectory: owner.isDirectory, escapesWorktree: false }
      }
    }
    throw new Error(`Unable to open terminal file target: ${mappedFilePath}`)
  }

  if (isLiveCwdLink(deps)) {
    try {
      const liveOwner = await resolveHostWorkspaceFile(fileContext, deps.relativeLinkPath, {
        ...deps,
        openWithSystemDefault,
        hostFileOnly: true,
        forceHostResolve: true,
        cwd: deps.relativeLinkCwd
      })
      if (liveOwner) {
        return fromOwner(liveOwner)
      }
    } catch (liveError) {
      if (!isCurrentRequest()) {
        return null
      }
      if (!isMissingRuntimePathError(liveError) && !isSshWorkspaceGrantRefusal(liveError)) {
        throw liveError
      }
    }
    if (!isCurrentRequest()) {
      return null
    }
  }
  const owner = await resolveHostWorkspaceFile(fileContext, mappedFilePath, {
    ...deps,
    openWithSystemDefault
  })
  if (owner) {
    return fromOwner(owner)
  }
  const statResult = await statUserOpenedPath(fileContext, mappedFilePath)
  return {
    worktreeId,
    worktreePath,
    mappedFilePath,
    fileContext,
    hostWorkspaceFile: null,
    hostGrant: null,
    clientLocal: false,
    statResult
  }
}
