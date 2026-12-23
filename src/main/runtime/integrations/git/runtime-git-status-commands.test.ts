import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { getRuntimeFolderWorkspaceInstanceId } from '../../workspaces/catalog/runtime-folder-workspace'
import { OrcaRuntimeService } from '../../orca-runtime'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeGitCommandHost, RuntimeGitTarget } from './runtime-git-command-target'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { RuntimeGitCommands } from './orca-runtime-git'
import { GIT_METHODS } from '../../rpc/methods/source-control/git/git'
import { RuntimeGitStatusCommands } from './runtime-git-status-commands'

function targetFor(
  path: string,
  kind: Repo['kind'],
  hosts: { repo?: ExecutionHostId; target: ExecutionHostId } = { target: 'local' }
): RuntimeGitTarget {
  const git = { path, head: 'HEAD', branch: '', isBare: false, isMainWorktree: true }
  return {
    worktree: {
      ...git,
      git,
      id: `repo-1::${path}`,
      repoId: 'repo-1',
      displayName: 'project',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    },
    repo: {
      id: 'repo-1',
      path,
      displayName: 'project',
      badgeColor: '',
      addedAt: 0,
      kind,
      ...(hosts.repo ? { executionHostId: hosts.repo } : {})
    },
    executionHostId: hosts.target
  }
}

function commandsFor(target: RuntimeGitTarget): RuntimeGitStatusCommands {
  const host: RuntimeGitCommandHost = {
    resolveRuntimeGitTarget: async () => target,
    getRuntimeSettings: () => ({})
  }
  return new RuntimeGitStatusCommands(host)
}

describe('RuntimeGitStatusCommands.getRuntimeGitStatus', () => {
  let enclosingRepoPath: string
  let nestedFolderPath: string

  beforeEach(() => {
    enclosingRepoPath = mkdtempSync(join(tmpdir(), 'runtime-git-status-'))
    execFileSync('git', ['init', '-q', enclosingRepoPath])
    writeFileSync(join(enclosingRepoPath, 'enclosing.txt'), 'dirty\n')
    nestedFolderPath = join(enclosingRepoPath, 'nested')
    mkdirSync(nestedFolderPath)
    writeFileSync(join(nestedFolderPath, 'nested.txt'), 'dirty\n')
  })

  afterEach(() => {
    rmSync(enclosingRepoPath, { recursive: true, force: true })
  })

  it('reports no changes for a folder project nested inside a git repo', async () => {
    const status = await commandsFor(targetFor(nestedFolderPath, 'folder')).getRuntimeGitStatus(
      'id:repo-1'
    )

    expect(status).toEqual({
      entries: [],
      conflictOperation: 'unknown',
      readError: 'fatal: not a git repository (or any of the parent directories): .git'
    })
  })

  it("refuses an SSH target this process does not serve when the folder row is another host's", async () => {
    const commands = commandsFor(
      targetFor(nestedFolderPath, 'folder', { repo: 'ssh:a', target: 'ssh:b' })
    )

    await expect(commands.getRuntimeGitStatus('id:repo-1')).rejects.toBeInstanceOf(
      SshHostNotServedError
    )
  })

  it("keeps reporting a git repo's own changes", async () => {
    const status = await commandsFor(targetFor(enclosingRepoPath, 'git')).getRuntimeGitStatus(
      'id:repo-1'
    )

    expect(status.entries.map((entry) => entry.path).sort()).toEqual([
      'enclosing.txt',
      'nested/nested.txt'
    ])
  })
})

it('keeps overlapping paired stages on the checkout selected for each user act', async () => {
  const root = mkdtempSync(join(tmpdir(), 'paired-stage-'))
  try {
    const paths = ['first', 'second'].map((name) => {
      const path = join(root, name)
      execFileSync('git', ['init', '-q', path])
      writeFileSync(join(path, name), name)
      return path
    })
    const pending = paths.map((path) => targetFor(path, 'git'))
    const runtime = new RuntimeGitCommands({
      getRuntimeSettings: () => ({}),
      resolveRuntimeGitTarget: async () => {
        const selected = pending.shift()
        if (!selected) {
          throw new Error('No active checkout remains')
        }
        return selected
      }
    })
    const stage = GIT_METHODS.find((method) => method.name === 'git.stage')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stage only consumes the Git commands on the runtime.
    const context = { runtime } as unknown as Parameters<typeof stage.handler>[1]
    await Promise.all(
      ['first', 'second'].map((filePath) =>
        stage.handler({ worktree: 'active', filePath }, context)
      )
    )
    expect(
      paths.map((path) => execFileSync('git', ['ls-files'], { cwd: path, encoding: 'utf8' }))
    ).toEqual(['first\n', 'second\n'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['folder', 'repo', 'session'])(
  'refuses a pending stage after %s removal leaves the checkout intact',
  async (kind) => {
    const folderPath = mkdtempSync(join(tmpdir(), 'paired-folder-'))
    try {
      execFileSync('git', ['init', '-q', folderPath])
      writeFileSync(join(folderPath, 'file'), 'content')
      const folder = storeFolderWorkspace({
        id: 'one',
        projectGroupId: 'group',
        folderPath,
        executionHostId: 'local'
      })
      const repo = targetFor(folderPath, kind === 'session' ? 'folder' : 'git').repo!
      const instanceId = '22222222-2222-2222-2222-222222222222'
      const sessionId = getRuntimeFolderWorkspaceInstanceId(repo, instanceId)
      const worktreeId =
        kind === 'session' ? sessionId : [repo.id, folderPath.replaceAll('\\', '/')].join('::')
      const selector = kind === 'folder' ? 'folder:one' : `id:${worktreeId}`
      let registered = true
      const hasRepo = () => kind === 'session' || (kind === 'repo' && registered)
      const runtime = new OrcaRuntimeService(
        partialRuntimeStore({
          getFolderWorkspaces: () => (registered && kind === 'folder' ? [folder] : []),
          getRepos: () => (hasRepo() ? [repo] : []),
          getRepoForHost: (id, host) =>
            hasRepo() && id === repo.id && host === 'local' ? repo : undefined,
          getAllWorktreeMeta: () =>
            kind === 'session' && registered
              ? {
                  [sessionId]: mergeWorktreeMetaForWrite(undefined, { instanceId, hostId: 'local' })
                }
              : {},
          setWorktreeMeta: (_target, patch) => mergeWorktreeMetaForWrite(undefined, patch)
        })
      )
      await expect(
        runtime.runRuntimeGitUserAct(selector, async (commands) => {
          registered = false
          return commands.stageRuntimeGitPath(selector, 'file')
        })
      ).rejects.toThrow('selector_not_found')
      expect(registered).toBe(false)
      expect(execFileSync('git', ['ls-files'], { cwd: folderPath, encoding: 'utf8' })).toBe('')
    } finally {
      rmSync(folderPath, { recursive: true, force: true })
    }
  }
)
