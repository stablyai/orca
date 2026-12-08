import { describe, expect, it } from 'vitest'
import type { NestedRepoScanResult } from '../../shared/project/groups/project-group-types'
import { scanNestedRepos } from './nested-repo-discovery'
import type { NestedRepoDirectoryEntry, NestedRepoScanFilesystem } from './nested-repo-scan-rules'

type TreeNode = {
  dirs?: Record<string, TreeNode>
  files?: Record<string, string>
  isGitRepo?: boolean
  symlinks?: string[]
}

function createMemoryFilesystem(
  rootPath: string,
  tree: TreeNode,
  options: { selectedIsGitRepo: boolean }
): NestedRepoScanFilesystem {
  const resolveNode = (targetPath: string): TreeNode | null => {
    if (targetPath === rootPath) {
      return tree
    }
    const prefix = `${rootPath}/`
    if (!targetPath.startsWith(prefix)) {
      return null
    }
    const segments = targetPath.slice(prefix.length).split('/').filter(Boolean)
    let current: TreeNode | undefined = tree
    for (const segment of segments) {
      current = current?.dirs?.[segment]
      if (!current) {
        return null
      }
    }
    return current
  }

  return {
    readDirectory: async (dirPath) => {
      const node = resolveNode(dirPath)
      if (!node) {
        throw new Error(`ENOENT: ${dirPath}`)
      }
      const entries: NestedRepoDirectoryEntry[] = []
      for (const name of Object.keys(node.dirs ?? {})) {
        entries.push({ name, isDirectory: true, isSymlink: false })
      }
      for (const name of node.symlinks ?? []) {
        entries.push({ name, isDirectory: true, isSymlink: true })
      }
      for (const name of Object.keys(node.files ?? {})) {
        entries.push({ name, isDirectory: false, isSymlink: false })
      }
      return entries
    },
    readTextFile: async (filePath) => {
      const lastSlash = filePath.lastIndexOf('/')
      const parent = resolveNode(filePath.slice(0, lastSlash))
      const name = filePath.slice(lastSlash + 1)
      const content = parent?.files?.[name]
      if (content === undefined) {
        throw new Error(`ENOENT: ${filePath}`)
      }
      return content
    },
    joinPath: (parentPath, childName) => `${parentPath}/${childName}`,
    basename: (filePath) => filePath.split('/').at(-1) ?? filePath,
    hasGitMarker: (targetPath) => resolveNode(targetPath)?.isGitRepo === true,
    isSelectedPathGitRepo: () => options.selectedIsGitRepo
  }
}

describe('scanNestedRepos', () => {
  it('discovers direct and deeper nested repos ignored by root .gitignore inside a git repo', async () => {
    const progressEvents: NestedRepoScanResult[] = []
    const fs = createMemoryFilesystem(
      '/workspace/root-repo',
      {
        isGitRepo: true,
        files: {
          '.gitignore': 'tools/\ndocumentation/\n'
        },
        dirs: {
          '.git': {},
          tools: { isGitRepo: true },
          documentation: {
            dirs: {
              spec_a: { isGitRepo: true },
              spec_b: { isGitRepo: true }
            }
          },
          node_modules: {
            dirs: {
              dep_repo: { isGitRepo: true }
            }
          }
        }
      },
      { selectedIsGitRepo: true }
    )

    const result = await scanNestedRepos({
      path: '/workspace/root-repo',
      filesystem: fs,
      onProgress: (scan) => progressEvents.push(scan)
    })

    expect(result.selectedPathKind).toBe('git_repo')
    expect(result.repos).toEqual([
      { path: '/workspace/root-repo/tools', displayName: 'tools', depth: 1 },
      { path: '/workspace/root-repo/documentation/spec_a', displayName: 'spec_a', depth: 2 },
      { path: '/workspace/root-repo/documentation/spec_b', displayName: 'spec_b', depth: 2 }
    ])
    expect(progressEvents.length).toBe(3)
    expect(progressEvents.every((event) => event.selectedPathKind === 'git_repo')).toBe(true)
  })

  it('still respects built-in skipped dirs, depth > 0 dot-dirs, subfolder .gitignore, and maxDepth for git roots', async () => {
    const fs = createMemoryFilesystem(
      '/workspace/root-repo',
      {
        isGitRepo: true,
        files: {
          '.gitignore': '*\n'
        },
        dirs: {
          '.git': { dirs: { inside_git: { isGitRepo: true } } },
          dist: { dirs: { built_repo: { isGitRepo: true } } },
          packages: {
            files: {
              '.gitignore': 'ignored-sub/\n'
            },
            dirs: {
              '.hidden': { isGitRepo: true },
              'ignored-sub': { isGitRepo: true },
              kept: { isGitRepo: true },
              deep: {
                dirs: {
                  too_deep: { isGitRepo: true }
                }
              }
            }
          }
        }
      },
      { selectedIsGitRepo: true }
    )

    const result = await scanNestedRepos({
      path: '/workspace/root-repo',
      options: { maxDepth: 1 },
      filesystem: fs
    })

    expect(result.selectedPathKind).toBe('git_repo')
    expect(result.repos).toEqual([
      { path: '/workspace/root-repo/packages/kept', displayName: 'kept', depth: 2 }
    ])
  })

  it('returns selectedPathKind git_repo with empty repos when a git repo has no nested repos', async () => {
    const fs = createMemoryFilesystem(
      '/workspace/solo-repo',
      {
        isGitRepo: true,
        dirs: {
          '.git': {},
          src: { dirs: { utils: {} } }
        }
      },
      { selectedIsGitRepo: true }
    )

    const result = await scanNestedRepos({
      path: '/workspace/solo-repo',
      filesystem: fs
    })

    expect(result.selectedPathKind).toBe('git_repo')
    expect(result.repos).toEqual([])
  })

  it('preserves non_git_folder scanning and root .gitignore filtering for plain folders', async () => {
    const progressEvents: NestedRepoScanResult[] = []
    const fs = createMemoryFilesystem(
      '/workspace/plain-folder',
      {
        files: {
          '.gitignore': 'ignored-group/\n'
        },
        dirs: {
          app: { isGitRepo: true },
          'ignored-group': {
            dirs: {
              hidden_nested: { isGitRepo: true }
            }
          }
        }
      },
      { selectedIsGitRepo: false }
    )

    const result = await scanNestedRepos({
      path: '/workspace/plain-folder',
      filesystem: fs,
      onProgress: (scan) => progressEvents.push(scan)
    })

    expect(result.selectedPathKind).toBe('non_git_folder')
    expect(result.repos).toEqual([
      { path: '/workspace/plain-folder/app', displayName: 'app', depth: 1 }
    ])
    expect(progressEvents.every((event) => event.selectedPathKind === 'non_git_folder')).toBe(true)
  })
})
