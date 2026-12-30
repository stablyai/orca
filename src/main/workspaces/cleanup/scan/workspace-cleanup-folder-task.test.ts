// Virtual case-sensitive and case-insensitive FS tests for folder-task stray-root-file detection.
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'

type VirtualNode = {
  kind: 'dir' | 'file' | 'symlink'
  dev: bigint
  ino: bigint
  content?: string
  entries?: string[]
}

const fsState = vi.hoisted(() => ({
  caseInsensitive: false,
  nodes: new Map<string, VirtualNode>()
}))

function enoent(target: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`ENOENT: ${target}`)
  error.code = 'ENOENT'
  return error
}

function lookupNode(target: string): VirtualNode | undefined {
  const resolved = path.resolve(target)
  const exact = fsState.nodes.get(resolved)
  if (exact || !fsState.caseInsensitive) {
    return exact
  }
  const lower = resolved.toLowerCase()
  for (const [key, node] of fsState.nodes) {
    if (key.toLowerCase() === lower) {
      return node
    }
  }
  return undefined
}

vi.mock('node:fs/promises', () => {
  const mockFs = {
    lstat: async (target: string, options?: { bigint?: boolean }) => {
      const node = lookupNode(target)
      if (!node) {
        throw enoent(target)
      }
      return {
        dev: options?.bigint ? node.dev : Number(node.dev),
        ino: options?.bigint ? node.ino : Number(node.ino),
        nlink: options?.bigint ? 1n : 1,
        isDirectory: () => node.kind === 'dir',
        isFile: () => node.kind === 'file',
        isSymbolicLink: () => node.kind === 'symlink'
      }
    },
    readdir: async (target: string) => {
      const node = lookupNode(target)
      if (!node || node.kind !== 'dir') {
        throw enoent(target)
      }
      return (node.entries ?? []).map((name) => ({ name }))
    },
    readFile: async (target: string) => {
      const node = lookupNode(target)
      if (!node || node.kind !== 'file') {
        throw enoent(target)
      }
      return node.content ?? ''
    }
  }
  return { ...mockFs, default: mockFs }
})

vi.mock('../../../git/worktrees/catalog/worktree-stopped-distro', () => ({
  distroKeptStopped: async () => null,
  confirmedStoppedDistro: async () => undefined
}))

import { inspectFolderTaskRootExtraFiles } from './workspace-cleanup-folder-task'

const ROOT = path.resolve('/virtual/task-root')

function gitMember(relativePath: string): TaskFolderMemberCheckout {
  return {
    memberId: `member-${relativePath}`,
    kind: 'git',
    displayName: relativePath,
    repoId: `repo-${relativePath}`,
    sourcePath: path.resolve('/virtual/src', relativePath),
    checkoutPath: path.join(ROOT, relativePath),
    relativePath,
    branch: 'feat/task-1'
  }
}

describe('inspectFolderTaskRootExtraFiles case-sensitivity safety', () => {
  beforeEach(() => {
    fsState.caseInsensitive = false
    fsState.nodes.clear()
  })

  it('flags an unrelated differently-cased sibling directory on a case-sensitive volume', async () => {
    fsState.nodes.set(ROOT, { kind: 'dir', dev: 1n, ino: 1n, entries: ['api', 'API'] })
    fsState.nodes.set(path.join(ROOT, 'api'), { kind: 'dir', dev: 1n, ino: 100n, entries: [] })
    fsState.nodes.set(path.join(ROOT, 'API'), { kind: 'dir', dev: 1n, ino: 200n, entries: [] })

    const result = await inspectFolderTaskRootExtraFiles({
      taskFolderRoot: ROOT,
      members: [gitMember('api')]
    })

    expect(result).toEqual({
      kind: 'extra-files',
      extraRootFiles: { count: 1, samplePaths: ['API/'], complete: true }
    })
  })

  it('accepts an alternate-cased directory when filesystem identity matches the recorded member', async () => {
    fsState.caseInsensitive = true
    fsState.nodes.set(ROOT, { kind: 'dir', dev: 1n, ino: 1n, entries: ['API'] })
    fsState.nodes.set(path.join(ROOT, 'API'), { kind: 'dir', dev: 1n, ino: 100n, entries: [] })

    const result = await inspectFolderTaskRootExtraFiles({
      taskFolderRoot: ROOT,
      members: [gitMember('api')]
    })

    expect(result).toEqual({ kind: 'clean' })
  })

  it('flags a distinct uppercase manifest sibling alongside a valid .orca-task-folder.json', async () => {
    const manifestJson = JSON.stringify({
      version: 1,
      status: 'ready',
      taskFolderId: 'tf-1',
      projectRoot: '/virtual/src',
      taskFolderRoot: ROOT,
      members: [],
      linkedRootEntries: []
    })
    fsState.nodes.set(ROOT, {
      kind: 'dir',
      dev: 1n,
      ino: 1n,
      entries: ['api', '.orca-task-folder.json', '.ORCA-TASK-FOLDER.JSON']
    })
    fsState.nodes.set(path.join(ROOT, 'api'), { kind: 'dir', dev: 1n, ino: 100n, entries: [] })
    fsState.nodes.set(path.join(ROOT, '.orca-task-folder.json'), {
      kind: 'file',
      dev: 1n,
      ino: 300n,
      content: manifestJson
    })
    fsState.nodes.set(path.join(ROOT, '.ORCA-TASK-FOLDER.JSON'), {
      kind: 'file',
      dev: 1n,
      ino: 301n,
      content: 'user notes'
    })

    const result = await inspectFolderTaskRootExtraFiles({
      taskFolderRoot: ROOT,
      members: [gitMember('api')]
    })

    expect(result).toEqual({
      kind: 'extra-files',
      extraRootFiles: { count: 1, samplePaths: ['.ORCA-TASK-FOLDER.JSON'], complete: true }
    })
  })

  it('flags a distinct uppercase .ORCA directory alongside .orca', async () => {
    fsState.nodes.set(ROOT, {
      kind: 'dir',
      dev: 1n,
      ino: 1n,
      entries: ['api', '.orca', '.ORCA']
    })
    fsState.nodes.set(path.join(ROOT, 'api'), { kind: 'dir', dev: 1n, ino: 100n, entries: [] })
    fsState.nodes.set(path.join(ROOT, '.orca'), { kind: 'dir', dev: 1n, ino: 400n, entries: [] })
    fsState.nodes.set(path.join(ROOT, '.ORCA'), { kind: 'dir', dev: 1n, ino: 401n, entries: [] })

    const result = await inspectFolderTaskRootExtraFiles({
      taskFolderRoot: ROOT,
      members: [gitMember('api')]
    })

    expect(result).toEqual({
      kind: 'extra-files',
      extraRootFiles: { count: 1, samplePaths: ['.ORCA/'], complete: true }
    })
  })
})
