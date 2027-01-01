import { joinPath } from '@/lib/path'
import type { AppState } from '@/store/types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { normalizeRelativePath } from '#shared/file-access/cross-platform-path'
import { filterEntries } from '../../../sidebar/host-path-browser/remote-file-browser-entry-actions'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import type {
  HostBrowseEntryResolution,
  HostDirectoryListing
} from '#shared/file-listing/host-directory-browse'
import { browseRuntimeServerDirectory } from '@/runtime/files/reads/runtime-server-directory-browser'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { hostAbsentRefusal } from '@/lib/files/open/host-file-refusal'
import type { FileExplorerOperationOwner } from '@/lib/files/explorer/file-explorer-types'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'

export type HostBrowseSource = { kind: 'local' } | { kind: 'runtime'; environmentId: string }

/** A host's verdict on a clicked entry; `grantId` is the host's single-file read grant. */
export type HostEntryResolution = HostBrowseEntryResolution & { grantId?: string }

/** Null when Host mode cannot browse this workspace's host from this client. */
export function getHostBrowseSource(
  owner: FileExplorerOperationOwner,
  hasDesktopHostBrowse: boolean
): HostBrowseSource | null {
  if (owner.kind === 'runtime') {
    // A server lists its own disk, not that of an SSH target it reaches for this workspace.
    return owner.executionHostId === toRuntimeExecutionHostId(owner.environmentId)
      ? { kind: 'runtime', environmentId: owner.environmentId }
      : null
  }
  return owner.kind === 'local' && hasDesktopHostBrowse ? { kind: 'local' } : null
}

export function hasDesktopHostBrowseApi(): boolean {
  // The web client's window.api answers every missing member with a callable fallback.
  return (
    !isWebClientLocation() &&
    typeof window.api.fs.browseHostDir === 'function' &&
    typeof window.api.fs.resolveHostBrowseEntry === 'function'
  )
}

function requireDesktopFs(): Required<
  Pick<Window['api']['fs'], 'browseHostDir' | 'resolveHostBrowseEntry'>
> {
  const { browseHostDir, resolveHostBrowseEntry } = window.api.fs
  if (!browseHostDir || !resolveHostBrowseEntry) {
    throw new Error('Host browsing is not available in this client')
  }
  return { browseHostDir, resolveHostBrowseEntry }
}

export async function fetchHostDirectoryListing(
  source: HostBrowseSource,
  dirPath: string
): Promise<HostDirectoryListing> {
  return source.kind === 'local'
    ? requireDesktopFs().browseHostDir({ dirPath })
    : browseRuntimeServerDirectory(source.environmentId, dirPath, { wake: true })
}

async function listsAsDirectory(environmentId: string, path: string): Promise<boolean> {
  try {
    await browseRuntimeServerDirectory(environmentId, path, { wake: true })
    return true
  } catch {
    return false
  }
}

export async function resolveHostEntry(
  source: HostBrowseSource,
  entryPath: string,
  entry: DirEntry,
  workspace: { worktreeId: string; worktreePath: string }
): Promise<HostEntryResolution> {
  if (entry.isDirectory) {
    return { kind: 'directory', realPath: entryPath, workspaceRelativePath: null }
  }
  if (source.kind === 'local') {
    return requireDesktopFs().resolveHostBrowseEntry({
      targetPath: entryPath,
      workspaceRoot: workspace.worktreePath
    })
  }
  const resolved = await callRuntimeRpc(
    { kind: 'environment', environmentId: source.environmentId },
    'files.resolveTerminalPath',
    { worktree: toRuntimeWorktreeSelector(workspace.worktreeId), pathText: entryPath }
  )
  if (!resolved.exists) {
    if (resolved.relativePath !== null) {
      throw new Error(`ENOENT: not found: ${entryPath}`)
    }
    // Hosts without outside-file grants answer "absent" there, so only a listing proves a linked folder.
    if (entry.isSymlink && (await listsAsDirectory(source.environmentId, entryPath))) {
      return { kind: 'directory', realPath: entryPath, workspaceRelativePath: null }
    }
    throw await hostAbsentRefusal(source.environmentId, resolved.absolutePath ?? entryPath)
  }
  const realPath = resolved.absolutePath ?? entryPath
  const target = resolved.openTarget
  if (resolved.isDirectory) {
    return { kind: 'directory', realPath, workspaceRelativePath: null }
  }
  if (target?.kind === 'worktree-file') {
    return { kind: 'file', realPath, workspaceRelativePath: target.relativePath }
  }
  if (target?.kind === 'absolute-file') {
    return {
      kind: 'file',
      realPath: target.absolutePath,
      workspaceRelativePath: null,
      grantId: target.grantId
    }
  }
  return { kind: 'unsupported', realPath, workspaceRelativePath: null }
}

/** Outside the workspace (by the host's canonical verdict) a file opens read-only and is never saved with the session. */
export function hostFileToOpen(
  source: HostBrowseSource,
  workspace: { worktreeId: string; worktreePath: string },
  entryPath: string,
  { workspaceRelativePath, realPath, grantId }: HostEntryResolution
): Parameters<AppState['openFile']>[0] {
  const { worktreeId, worktreePath } = workspace
  // A grant is bound to the host's canonical path, so the tab must read that path.
  const filePath = workspaceRelativePath
    ? joinPath(worktreePath, workspaceRelativePath)
    : grantId
      ? realPath
      : entryPath
  return {
    filePath,
    worktreeId,
    runtimeEnvironmentId: source.kind === 'runtime' ? source.environmentId : null,
    language: detectLanguage(filePath),
    mode: 'edit',
    ...(workspaceRelativePath
      ? { relativePath: normalizeRelativePath(workspaceRelativePath, worktreePath) }
      : {
          // relativePath === filePath is how the editor recognizes an external file.
          relativePath: filePath,
          readOnly: true,
          hostBrowse: true,
          ...(grantId ? { terminalArtifactGrantId: grantId } : {})
        })
  }
}

export function filterHostEntries(
  entries: DirEntry[],
  query: string,
  showDotfiles: boolean
): DirEntry[] {
  return filterEntries(
    showDotfiles ? entries : entries.filter((entry) => !entry.name.startsWith('.')),
    query
  )
}
