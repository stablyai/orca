import { describe, expect, it } from 'vitest'
import { scanNestedRepos } from './nested-repo-discovery'
import type { NestedRepoDirectoryEntry, NestedRepoScanFilesystem } from './nested-repo-scan-rules'

function createFilesystem(
  directories: Record<string, NestedRepoDirectoryEntry[]>,
  gitRoots: ReadonlySet<string>
): NestedRepoScanFilesystem {
  return {
    readDirectory: async (dirPath) => directories[dirPath] ?? [],
    joinPath: (parentPath, childName) => `${parentPath}/${childName}`,
    basename: (path) => path.split('/').at(-1) ?? path,
    hasGitMarker: (path) => gitRoots.has(path),
    isSelectedPathGitRepo: async (path) => gitRoots.has(path)
  }
}

const directoryEntry = (name: string): NestedRepoDirectoryEntry => ({
  name,
  isDirectory: true
})

const fileEntry = (name: string): NestedRepoDirectoryEntry => ({
  name,
  isDirectory: false
})

describe('scanNestedRepos nested-root options', () => {
  const directories = {
    '/project': [directoryEntry('repo')],
    '/project/repo': [directoryEntry('inner')],
    '/project/repo/inner': []
  }
  const gitRoots = new Set(['/project', '/project/repo', '/project/repo/inner'])

  it('answers a Git root alone unless includeGitRoot asks to scan inside it', async () => {
    const filesystem = createFilesystem(directories, gitRoots)

    const defaultScan = await scanNestedRepos({
      path: '/project',
      options: { includeGitRoot: false },
      filesystem
    })
    expect(defaultScan.selectedPathKind).toBe('git_repo')
    expect(defaultScan.repos).toEqual([])

    const insideScan = await scanNestedRepos({
      path: '/project',
      options: { includeGitRoot: true },
      filesystem
    })
    expect(insideScan.repos.map((repo) => repo.path)).toEqual(['/project/repo'])
  })

  it('descends into a discovered repository only when includeNestedRepos is set', async () => {
    const filesystem = createFilesystem(directories, gitRoots)

    const shallowScan = await scanNestedRepos({
      path: '/project',
      options: { includeGitRoot: true },
      filesystem
    })
    expect(shallowScan.repos.map((repo) => repo.path)).toEqual(['/project/repo'])

    const deepScan = await scanNestedRepos({
      path: '/project',
      options: { includeGitRoot: true, includeNestedRepos: true },
      filesystem
    })
    expect(deepScan.repos.map((repo) => repo.path)).toEqual([
      '/project/repo',
      '/project/repo/inner'
    ])
  })

  it('honors .gitignore rules unless ignoreGitignoreRules is set', async () => {
    const ignoredDirectories = {
      '/project': [fileEntry('.gitignore'), directoryEntry('repo')],
      '/project/repo': [fileEntry('.git')]
    }
    const filesystem = {
      ...createFilesystem(ignoredDirectories, new Set()),
      readTextFile: async () => 'repo/\n'
    }
    const baseOptions = { includeGitRoot: true, worktreeRepositoriesOnly: true }

    const ignoredScan = await scanNestedRepos({
      path: '/project',
      options: baseOptions,
      filesystem
    })
    expect(ignoredScan.repos).toEqual([])

    const includedScan = await scanNestedRepos({
      path: '/project',
      options: { ...baseOptions, ignoreGitignoreRules: true },
      filesystem
    })
    expect(includedScan.repos.map((repo) => repo.path)).toEqual(['/project/repo'])
  })

  it('finds worktree repositories from folder listings without marker probes', async () => {
    const directoriesWithMarkers = {
      '/project': [directoryEntry('repo')],
      '/project/repo': [fileEntry('.git'), directoryEntry('inner')],
      '/project/repo/inner': [fileEntry('.git')]
    }
    let markerProbes = 0
    const filesystem = {
      ...createFilesystem(directoriesWithMarkers, new Set()),
      hasGitMarker: () => {
        markerProbes += 1
        return false
      }
    }

    const scan = await scanNestedRepos({
      path: '/project',
      options: {
        includeGitRoot: true,
        includeNestedRepos: true,
        worktreeRepositoriesOnly: true
      },
      filesystem
    })
    expect(scan.repos.map((repo) => repo.path)).toEqual(['/project/repo', '/project/repo/inner'])
    expect(markerProbes).toBe(0)
  })
})
