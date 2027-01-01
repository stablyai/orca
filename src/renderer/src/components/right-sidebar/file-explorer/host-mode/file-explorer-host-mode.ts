import { joinPath } from '@/lib/path'
import type { AppState } from '@/store/types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { normalizeRelativePath } from '#shared/file-access/cross-platform-path'
import { isRemoteFileBrowserFilterQueryTooLarge } from '../../../sidebar/host-path-browser/remote-file-browser-entry-actions'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import {
  filterHostBrowseEntries,
  type HostBrowseEntryResolution,
  type HostDirectoryListing
} from '#shared/file-listing/host-directory-browse'
import { browseRuntimeServerDirectory } from '@/runtime/files/reads/runtime-server-directory-browser'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { hostAbsentRefusal } from '@/lib/files/open/host-file-refusal'
import { exactHostBrowsePath, isUncBrowsePath } from '#shared/file-access/host-browse-paths'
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

export type HostBrowseFilter = { query: string; showDotfiles: boolean }

/** What a host is asked to match; an oversized filter matches nothing, so it is never sent. */
export function hostBrowseFilter(typed: string, showDotfiles: boolean): HostBrowseFilter {
  return { query: isRemoteFileBrowserFilterQueryTooLarge(typed) ? '' : typed.trim(), showDotfiles }
}

// About 124 KB: a 1 MB/s link moves it in the time a host needs to list 100,000 entries.
const HOST_BROWSE_PAGE_SIZE = 2_000

/** A server answers with one filtered page, appended to `previous`; a local folder is listed whole. */
export async function fetchHostDirectoryListing(
  source: HostBrowseSource,
  dirPath: string,
  filter: HostBrowseFilter,
  previous?: HostDirectoryListing
): Promise<HostDirectoryListing> {
  const exactPath = exactHostBrowsePath(dirPath)
  if (source.kind === 'local') {
    return requireDesktopFs().browseHostDir({ dirPath: exactPath })
  }
  const last = previous?.entries.at(-1)
  const next = await browseRuntimeServerDirectory(
    source.environmentId,
    exactPath,
    { wake: true },
    {
      limit: HOST_BROWSE_PAGE_SIZE,
      query: filter.query,
      hideDotfiles: !filter.showDotfiles,
      ...(last ? { after: { name: last.name, isDirectory: last.isDirectory } } : {})
    }
  )
  // A whole folder, or another one, replaces the rows instead of mixing with them.
  if (!previous || next.hasMore === undefined || next.resolvedPath !== previous.resolvedPath) {
    return next
  }
  // An entry that changed type since the last page is listed again; only its new row is true.
  const relisted = new Set(next.entries.map((entry) => entry.name))
  const kept = previous.entries.filter((entry) => !relisted.has(entry.name))
  return { ...next, entries: [...kept, ...next.entries] }
}

async function listsAsDirectory(source: HostBrowseSource, path: string): Promise<boolean> {
  try {
    await fetchHostDirectoryListing(source, path, hostBrowseFilter('', true))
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
    if (entry.isSymlink && (await listsAsDirectory(source, entryPath))) {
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

/** A file outside the workspace, or that may be, opens read-only and is not saved with the session. */
export function hostFileToOpen(
  source: HostBrowseSource,
  workspace: { worktreeId: string; worktreePath: string },
  entry: { path: string; throughLink: boolean },
  { workspaceRelativePath, realPath, grantId }: HostEntryResolution
): Parameters<AppState['openFile']>[0] {
  const { worktreeId, worktreePath } = workspace
  // A link can be repointed, so read the resolved path, but not a mapped drive's share: that name needs approval.
  const outsidePath =
    !grantId && isUncBrowsePath(realPath) && !isUncBrowsePath(entry.path) ? entry.path : realPath
  const filePath = workspaceRelativePath
    ? joinPath(worktreePath, workspaceRelativePath)
    : outsidePath
  // A server judges a path as spelled, so a link in the workspace may lead out of it.
  const mayBeOutside = !workspaceRelativePath || (source.kind === 'runtime' && entry.throughLink)
  return {
    filePath,
    worktreeId,
    runtimeEnvironmentId: source.kind === 'runtime' ? source.environmentId : null,
    language: detectLanguage(filePath),
    mode: 'edit',
    // relativePath === filePath is how the editor recognizes an external file.
    relativePath: workspaceRelativePath
      ? normalizeRelativePath(workspaceRelativePath, worktreePath)
      : filePath,
    ...(mayBeOutside ? { readOnly: true, hostBrowse: true } : {}),
    ...(grantId ? { terminalArtifactGrantId: grantId } : {})
  }
}

export function filterHostEntries(
  entries: DirEntry[],
  query: string,
  showDotfiles: boolean
): DirEntry[] {
  return isRemoteFileBrowserFilterQueryTooLarge(query)
    ? []
    : filterHostBrowseEntries(entries, query, !showDotfiles)
}
