import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeGitCommandHost, RuntimeGitTarget } from './runtime-git-command-target'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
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
