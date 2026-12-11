import { joinPath } from '@/lib/path'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { normalizeRelativePath } from '../../../../../../shared/file-access/cross-platform-path'
import { isRemoteFileBrowserFilterQueryTooLarge } from '../../../sidebar/host-path-browser/remote-file-browser-entry-actions'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import {
  filterHostBrowseEntries,
  type HostBrowseEntryResolution,
  type HostDirectoryListing
} from '../../../../../../shared/file-listing/host-directory-browse'
import type { RuntimeTerminalPathResolution } from '../../../../../../shared/terminal/runtime-terminal-file-path'
import { browseRuntimeServerDirectory } from '@/runtime/files/reads/runtime-server-directory-browser'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { hostAbsentRefusal } from '../../../terminal-pane/host-files/host-file-refusal'
import type { FileExplorerOperationOwner } from '../tree/file-explorer-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type HostBrowseSource =
  | { kind: 'local' }
  | { kind: 'runtime'; environmentId: string; executionHostId: ExecutionHostId }

/** A host's verdict on a clicked entry; `grantId` is the host's single-file read grant. */
export type HostEntryResolution = HostBrowseEntryResolution & { grantId?: string }

/** Null when Host mode cannot browse this workspace's host from this client. */
export function getHostBrowseSource(
  owner: FileExplorerOperationOwner,
  hasDesktopHostBrowse: boolean
): HostBrowseSource | null {
  // Why: SSH workspaces run on the host's runtime; a bare SSH owner has no file provider to open with.
  if (owner.kind === 'runtime') {
    return {
      kind: 'runtime',
      environmentId: owner.environmentId,
      executionHostId: owner.executionHostId
    }
  }
  return owner.kind === 'local' && hasDesktopHostBrowse ? { kind: 'local' } : null
}

export function hasDesktopHostBrowseApi(): boolean {
  // Why: the web client's window.api answers every missing member with a callable fallback.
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

// Why 2,000: ~124 KB of JSON, which a 1 MB/s link moves in about the time a host lists 100k entries.
const HOST_BROWSE_PAGE_SIZE = 2_000

/**
 * Remote hosts answer one filtered page, or with `more` the page after it, appended; local
 * listings stay whole and the list filters them.
 */
export async function fetchHostDirectoryListing(
  source: HostBrowseSource,
  dirPath: string,
  filter: HostBrowseFilter,
  more?: HostDirectoryListing
): Promise<HostDirectoryListing> {
  if (source.kind === 'local') {
    return requireDesktopFs().browseHostDir({ dirPath })
  }
  const query = isRemoteFileBrowserFilterQueryTooLarge(filter.query) ? '' : filter.query.trim()
  const last = more?.entries.at(-1)
  const next = await browseRuntimeServerDirectory(source.environmentId, dirPath, {
    limit: HOST_BROWSE_PAGE_SIZE,
    ...(last ? { after: { name: last.name, isDirectory: last.isDirectory } } : {}),
    ...(query ? { query } : {}),
    ...(filter.showDotfiles ? {} : { hideDotfiles: true })
  })
  // Why: a host swapped for an older build between pages answers with the whole folder.
  if (!more || next.hasMore === undefined) {
    return next
  }
  // Why: an entry that changed type between pages sorts again on a later page; the newer row
  // wins so names stay unique and the row opens as what it is now.
  const relisted = new Set(next.entries.map((entry) => entry.name))
  return {
    ...more,
    entries: [...more.entries.filter((entry) => !relisted.has(entry.name)), ...next.entries],
    total: next.total,
    hasMore: next.hasMore
  }
}

/** False when `filter` needs a new first page: `listing`, fetched for `listedFor`, may lack its entries. */
export function hostListingAnswers(
  listing: HostDirectoryListing,
  listedFor: HostBrowseFilter,
  filter: HostBrowseFilter
): boolean {
  // Why: an unpaged reply (local, or a host that predates paging) is the whole folder, and an
  // oversized filter matches nothing, so neither needs the host.
  if (listing.hasMore === undefined || isRemoteFileBrowserFilterQueryTooLarge(filter.query)) {
    return true
  }
  const listedNeedle = listedFor.query.trim().toLowerCase()
  const needle = filter.query.trim().toLowerCase()
  if (needle === listedNeedle && listedFor.showDotfiles === filter.showDotfiles) {
    return true
  }
  // A complete answer to a broader filter holds every entry of a narrower one.
  return (
    !listing.hasMore &&
    needle.includes(listedNeedle) &&
    (listedFor.showDotfiles || !filter.showDotfiles)
  )
}

/**
 * The folder a filter change must relist, or null: none is shown, it belongs to another visit, or
 * its settled listing already answers `filter`. A request in flight was sent with an older filter.
 */
export function hostFilterRefetchPath(
  session: {
    key: string
    listing: HostDirectoryListing | null
    listedFor: HostBrowseFilter
    pendingPath: string | null
  } | null,
  visitKey: string | null,
  filter: HostBrowseFilter
): string | null {
  const path = session?.pendingPath ?? session?.listing?.resolvedPath
  if (session?.key !== visitKey || !path) {
    return null
  }
  const answered =
    session.pendingPath === null &&
    session.listing !== null &&
    hostListingAnswers(session.listing, session.listedFor, filter)
  return answered ? null : path
}

/** Another folder is listed unfiltered: useFileExplorerHostMode clears the filter once it shows. */
export function filterForListing(
  dirPath: string,
  session: { listing: HostDirectoryListing | null } | null,
  filter: HostBrowseFilter
): HostBrowseFilter {
  return dirPath === session?.listing?.resolvedPath ? filter : { ...filter, query: '' }
}

async function listsAsDirectory(environmentId: string, path: string): Promise<boolean> {
  try {
    await browseRuntimeServerDirectory(environmentId, path, { limit: 1 })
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
  const resolved = await callRuntimeRpc<RuntimeTerminalPathResolution>(
    { kind: 'environment', environmentId: source.environmentId },
    'files.resolveTerminalPath',
    { worktree: toRuntimeWorktreeSelector(workspace.worktreeId), pathText: entryPath }
  )
  if (!resolved.exists) {
    if (resolved.relativePath !== null) {
      throw new Error(`ENOENT: not found: ${entryPath}`)
    }
    // Why: hosts without outside-file grants answer "absent" for every path outside their
    // workspaces, so a symlinked folder there is only provable by listing it.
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
    // Why: the grant is bound to the host's canonical path, so the tab must read that path.
    return {
      kind: 'file',
      realPath: target.absolutePath,
      workspaceRelativePath: null,
      grantId: target.grantId
    }
  }
  return { kind: 'unsupported', realPath, workspaceRelativePath: null }
}

export type HostFileOpenPlan =
  | { kind: 'workspace'; filePath: string; relativePath: string }
  | { kind: 'external'; filePath: string; grantId?: string }

// Why: ownership follows main's canonical verdict, so a workspace symlink that leaves the
// workspace stays read-only and one pointing in reuses the tree's tab.
export function planHostFileOpen({
  worktreePath,
  entryPath,
  workspaceRelativePath,
  realPath,
  grantId
}: {
  worktreePath: string
  entryPath: string
  workspaceRelativePath: string | null
  realPath?: string
  grantId?: string
}): HostFileOpenPlan {
  return workspaceRelativePath
    ? {
        kind: 'workspace',
        filePath: joinPath(worktreePath, workspaceRelativePath),
        relativePath: normalizeRelativePath(workspaceRelativePath)
      }
    : grantId && realPath
      ? { kind: 'external', filePath: realPath, grantId }
      : { kind: 'external', filePath: entryPath }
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
