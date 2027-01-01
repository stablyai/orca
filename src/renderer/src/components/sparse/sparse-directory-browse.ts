import { joinPath } from '@/lib/path'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import { compareFileNames } from '#shared/file-listing/file-name-sort'
import { browseRemoteHostDirectory } from '@/runtime/files/reads/runtime-remote-directory-browser'

const HIDDEN_BROWSE_DIRECTORIES = new Set(['.git', 'node_modules'])

/** Hide tool caches and hidden directories from browsing; literal preset input remains a separate path. */
function listBrowsableDirectories(entries: Pick<DirEntry, 'name' | 'isDirectory'>[]): string[] {
  return entries
    .filter(
      (entry) =>
        entry.isDirectory &&
        !entry.name.startsWith('.') &&
        !HIDDEN_BROWSE_DIRECTORIES.has(entry.name)
    )
    .map((entry) => entry.name)
    .sort(compareFileNames)
}

export function joinSparseBrowsePath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name
}

/** Cumulative breadcrumb segments for `apps/web` → apps, apps/web. */
export function getSparseBrowseTrail(relativePath: string): { name: string; path: string }[] {
  if (!relativePath) {
    return []
  }
  const trail: { name: string; path: string }[] = []
  let prefix = ''
  for (const name of relativePath.split('/')) {
    prefix = joinSparseBrowsePath(prefix, name)
    trail.push({ name, path: prefix })
  }
  return trail
}

export async function readSparseBrowseDirectories(
  rootPath: string,
  relativePath: string,
  hostId: ExecutionHostId,
  connectionId?: string
): Promise<string[]> {
  const owner = parseRoutableExecutionHostId(hostId)
  if (!owner) {
    throw new Error('The project host is unresolved')
  }
  const dirPath = joinPath(rootPath, relativePath)
  if (owner.kind === 'local') {
    return listBrowsableDirectories(await window.api.fs.readDir({ dirPath, connectionId }))
  }
  const listing = await browseRemoteHostDirectory({
    dirPath,
    targetId: owner.kind === 'ssh' ? owner.targetId : connectionId,
    runtimeEnvironmentId: owner.kind === 'runtime' ? owner.environmentId : undefined
  })
  // Git cone mode cannot select a linked folder; SSH listings do not mark links.
  return listBrowsableDirectories(
    listing.entries.filter((entry) => !('isSymlink' in entry && entry.isSymlink))
  )
}
