import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  materializeCompanionMembersForWorktree,
  type ResolvedWorktreeMember
} from './project-worktree-companion-members'

const tempDirs: string[] = []

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

function gitOutput(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function initRepo(repoPath: string, files: Record<string, string>): Promise<void> {
  await fs.mkdir(repoPath, { recursive: true })
  git(repoPath, 'init', '-b', 'main')
  git(repoPath, 'config', 'user.email', 'test@orca.local')
  git(repoPath, 'config', 'user.name', 'Orca Test')
  await fs.writeFile(path.join(repoPath, '.gitignore'), '.env\n', 'utf8')
  git(repoPath, 'add', '.gitignore')
  git(repoPath, 'commit', '-m', 'init')
  for (const [rel, content] of Object.entries(files)) {
    await fs.writeFile(path.join(repoPath, rel), content, 'utf8')
  }
}

function member(name: string, sourcePath: string): ResolvedWorktreeMember {
  return { memberId: name, displayName: name, kind: 'git', sourcePath, segment: name }
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('materializeCompanionMembersForWorktree', () => {
  it('copies gitignored .worktreeinclude entries into companion checkouts', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const apiPath = path.join(root, 'api')
    const webPath = path.join(root, 'web')
    await initRepo(apiPath, {})
    await initRepo(webPath, {
      '.env': 'FROM=web\n',
      'notes.txt': 'not ignored\n',
      '.worktreeinclude': '.env\nnotes.txt\n'
    })
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'api')
    git(apiPath, 'worktree', 'add', '-b', 'feat/env', anchorCheckout)

    await materializeCompanionMembersForWorktree({
      plan: {
        projectId: 'proj',
        anchor: member('api', apiPath),
        companions: [member('web', webPath)]
      },
      taskRootPath: taskRoot,
      anchorCheckoutPath: anchorCheckout,
      branchName: 'feat/env'
    })

    expect(await fs.readFile(path.join(taskRoot, 'web', '.env'), 'utf8')).toBe('FROM=web\n')
    await expect(fs.lstat(path.join(taskRoot, 'web', 'notes.txt'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('resolves a slashed member base override that exists only as a remote-tracking branch', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const apiPath = path.join(root, 'api')
    const upstreamPath = path.join(root, 'web-upstream')
    const webPath = path.join(root, 'web')
    await Promise.all([initRepo(apiPath, {}), initRepo(upstreamPath, {})])
    git(upstreamPath, 'checkout', '-b', 'feature/foo')
    git(upstreamPath, 'commit', '--allow-empty', '-m', 'feature')
    git(upstreamPath, 'checkout', 'main')
    git(root, 'clone', upstreamPath, webPath)
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'api')
    git(apiPath, 'worktree', 'add', '-b', 'feat/x', anchorCheckout)

    await materializeCompanionMembersForWorktree({
      plan: {
        projectId: 'proj',
        anchor: member('api', apiPath),
        companions: [{ ...member('web', webPath), defaultBaseBranch: 'main' }]
      },
      taskRootPath: taskRoot,
      anchorCheckoutPath: anchorCheckout,
      branchName: 'feat/x',
      memberBaseBranches: { web: 'feature/foo' }
    })

    const revParse = (cwd: string, ref: string): string =>
      execFileSync('git', ['rev-parse', ref], { cwd, encoding: 'utf8' }).trim()
    expect(revParse(path.join(taskRoot, 'web'), 'HEAD')).toBe(
      revParse(webPath, 'origin/feature/foo')
    )
  })

  it('rejects an unresolvable member base override and rolls back created companions', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const apiPath = path.join(root, 'api')
    const webPath = path.join(root, 'web')
    const docsPath = path.join(root, 'docs')
    await Promise.all([initRepo(apiPath, {}), initRepo(webPath, {}), initRepo(docsPath, {})])
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'api')
    git(apiPath, 'worktree', 'add', '-b', 'feat/x', anchorCheckout)

    await expect(
      materializeCompanionMembersForWorktree({
        plan: {
          projectId: 'proj',
          anchor: member('api', apiPath),
          companions: [
            { ...member('web', webPath), defaultBaseBranch: 'main' },
            { ...member('docs', docsPath), defaultBaseBranch: 'main' }
          ]
        },
        taskRootPath: taskRoot,
        anchorCheckoutPath: anchorCheckout,
        branchName: 'feat/x',
        memberBaseBranches: { web: '  ', docs: 'typo-branch' }
      })
    ).rejects.toThrow('Base branch "typo-branch" was not found in project member "docs"')

    await expect(fs.lstat(path.join(taskRoot, 'web'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.lstat(path.join(taskRoot, 'docs'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(() => git(webPath, 'show-ref', '--verify', 'refs/heads/feat/x')).toThrow()
    expect(() => git(docsPath, 'show-ref', '--verify', 'refs/heads/feat/x')).toThrow()
  })

  // Runs dozens of real Git processes, which take over 5 s on a busy Windows machine.
  it('undoes a companion whose post-checkout hook fails, so the same name works next time', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const [webPath, apiPath, docsPath] = ['web', 'api', 'docs'].map((name) => path.join(root, name))
    await Promise.all([initRepo(webPath, {}), initRepo(apiPath, {}), initRepo(docsPath, {})])
    const hookPath = path.join(apiPath, '.git', 'hooks', 'post-checkout')
    await fs.mkdir(path.dirname(hookPath), { recursive: true })
    await fs.writeFile(hookPath, '#!/bin/sh\necho "hook failed" >&2\nexit 1\n', { mode: 0o755 })
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'web')
    git(webPath, 'worktree', 'add', '-b', 'feat/x', anchorCheckout)
    const materialize = () =>
      materializeCompanionMembersForWorktree({
        plan: {
          projectId: 'proj',
          anchor: member('web', webPath),
          companions: [member('docs', docsPath), member('api', apiPath)]
        },
        taskRootPath: taskRoot,
        anchorCheckoutPath: anchorCheckout,
        branchName: 'feat/x'
      })

    await expect(materialize()).rejects.toThrow(/hook failed/)

    expect(await fs.readdir(taskRoot)).toEqual(['web'])
    for (const repoPath of [apiPath, docsPath]) {
      expect(
        gitOutput(repoPath, 'worktree', 'list', '--porcelain').match(/^worktree /gm)
      ).toHaveLength(1)
      expect(gitOutput(repoPath, 'branch', '--format=%(refname:short)')).toBe('main')
    }
    await fs.rm(hookPath)
    await expect(materialize()).resolves.toMatchObject({ members: { length: 3 } })
  }, 30_000)

  // Runs dozens of real Git processes, which take over 5 s on a busy Windows machine.
  it('keeps a branch that another process creates between the check and the add', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const [apiPath, upstreamPath, webPath] = ['api', 'web-upstream', 'web'].map((name) =>
      path.join(root, name)
    )
    await Promise.all([initRepo(apiPath, {}), initRepo(upstreamPath, {})])
    git(root, 'clone', upstreamPath, webPath)
    // The base refresh runs after the branch check and before the add; its remote side makes the branch.
    const racer = path.join(root, 'racer.sh').replaceAll('\\', '/')
    await fs.writeFile(
      racer,
      `git -C "${webPath.replaceAll('\\', '/')}" branch --no-track feat/x refs/remotes/origin/main\nexit 1\n`
    )
    git(webPath, 'config', 'remote.origin.uploadpack', `sh "${racer}"`)
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'api')
    git(apiPath, 'worktree', 'add', '-b', 'feat/x', anchorCheckout)

    await expect(
      materializeCompanionMembersForWorktree({
        plan: {
          projectId: 'proj',
          anchor: member('api', apiPath),
          companions: [{ ...member('web', webPath), defaultBaseBranch: 'main' }]
        },
        taskRootPath: taskRoot,
        anchorCheckoutPath: anchorCheckout,
        branchName: 'feat/x',
        refreshRemoteBase: true
      })
      // Git's own refusal, not Orca's earlier check.
    ).rejects.toThrow(/a branch named 'feat\/x' already exists/)

    expect(gitOutput(webPath, 'branch', '--list', '--format=%(refname:short)', 'feat/x')).toBe(
      'feat/x'
    )
  }, 30_000)
})
