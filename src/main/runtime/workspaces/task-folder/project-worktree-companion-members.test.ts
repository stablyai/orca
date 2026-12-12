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

  // Each companion's hook fails unless the other's starts while it is still running.
  async function materializeRendezvousMembers(anchorOrcaYaml?: string) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const apiPath = path.join(root, 'api')
    const webPath = path.join(root, 'web')
    const docsPath = path.join(root, 'docs')
    await Promise.all([initRepo(apiPath, {}), initRepo(webPath, {}), initRepo(docsPath, {})])
    if (anchorOrcaYaml) {
      await fs.writeFile(path.join(apiPath, 'orca.yaml'), anchorOrcaYaml, 'utf8')
    }
    const markers = path.join(root, 'markers').replaceAll('\\', '/')
    await fs.mkdir(markers)
    for (const [repoPath, self, other] of [
      [webPath, 'web', 'docs'],
      [docsPath, 'docs', 'web']
    ]) {
      const hook = `#!/bin/sh\ntouch "${markers}/${self}"\ni=0\nwhile [ ! -f "${markers}/${other}" ] && [ $i -lt 30 ]; do sleep 0.1; i=$((i+1)); done\n[ -f "${markers}/${other}" ]\n`
      await fs.writeFile(path.join(repoPath, '.git', 'hooks', 'post-checkout'), hook, {
        mode: 0o755
      })
    }
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'api')
    git(apiPath, 'worktree', 'add', '-b', 'feat/x', anchorCheckout)
    return materializeCompanionMembersForWorktree({
      plan: {
        projectId: 'proj',
        anchor: member('api', apiPath),
        companions: [member('web', webPath), member('docs', docsPath)]
      },
      taskRootPath: taskRoot,
      anchorCheckoutPath: anchorCheckout,
      branchName: 'feat/x'
    })
  }

  it('runs companion post-checkout hooks concurrently and keeps member order', async () => {
    const result = await materializeRendezvousMembers()
    expect(result.members.map((entry) => entry.memberId)).toEqual(['api', 'web', 'docs'])
  })

  it('creates companions one at a time when orca.yaml sets worktree.memberConcurrency to 1', async () => {
    await expect(
      materializeRendezvousMembers('worktree:\n  memberConcurrency: 1\n')
    ).rejects.toThrow('worktree')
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
})
