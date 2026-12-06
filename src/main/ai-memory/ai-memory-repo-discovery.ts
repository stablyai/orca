import { access, readdir } from 'node:fs/promises'
import path from 'node:path'

export type OrcaKnownRepo = {
  id: string
  name: string
  path: string
  isFolderWorkspace: boolean
  projectGroupId?: string | null
  projectGroupName?: string | null
}

async function hasChildProjectMarker(dirPath: string): Promise<boolean> {
  for (const marker of ['.git', '.ai-memory.toml']) {
    try {
      await access(path.join(dirPath, marker))
      return true
    } catch {
      // Check next marker.
    }
  }
  return false
}

function pathKey(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved
}

export async function expandMultiRootFolders(repos: OrcaKnownRepo[]): Promise<OrcaKnownRepo[]> {
  const seenPaths = new Set(repos.map((repo) => pathKey(repo.path)))
  const expanded: OrcaKnownRepo[] = [...repos]

  for (const repo of repos) {
    if (!repo.isFolderWorkspace) {
      continue
    }
    try {
      const entries = await readdir(repo.path, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) {
          continue
        }
        const childPath = path.join(repo.path, entry.name)
        const normalized = pathKey(childPath)
        if (seenPaths.has(normalized)) {
          continue
        }
        if (await hasChildProjectMarker(childPath)) {
          seenPaths.add(normalized)
          expanded.push({
            id: `subrepo:${repo.id}:${entry.name}`,
            name: entry.name,
            path: childPath,
            isFolderWorkspace: false,
            projectGroupId: repo.id,
            projectGroupName: repo.name
          })
        }
      }
    } catch {
      // Folder may not exist on disk yet.
    }
  }

  return expanded
}
