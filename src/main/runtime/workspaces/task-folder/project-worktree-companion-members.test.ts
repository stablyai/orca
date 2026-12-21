import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanupCompanionMembersForWorktree,
  materializeCompanionMembersForWorktree,
  rollbackCreatedCompanionMembers,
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

describe('nested companion members (meta repo layout)', () => {
  async function setup(ignoreRules: string): Promise<{
    root: string
    metaPath: string
    taskRoot: string
    anchorCheckout: string
  }> {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-nested-')))
    tempDirs.push(root)
    const metaPath = path.join(root, 'meta')
    await initRepo(metaPath, {})
    await fs.writeFile(path.join(metaPath, '.gitignore'), ignoreRules, 'utf8')
    git(metaPath, 'add', '.gitignore')
    git(metaPath, 'commit', '-m', 'ignore members')
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'meta')
    git(metaPath, 'worktree', 'add', '-b', 'feat/nested', anchorCheckout)
    return { root, metaPath, taskRoot, anchorCheckout }
  }

  async function materialize(
    ctx: { metaPath: string; taskRoot: string; anchorCheckout: string },
    companions: ResolvedWorktreeMember[]
  ): ReturnType<typeof materializeCompanionMembersForWorktree> {
    return materializeCompanionMembersForWorktree({
      plan: { projectId: 'proj', anchor: member('meta', ctx.metaPath), companions },
      taskRootPath: ctx.taskRoot,
      anchorCheckoutPath: ctx.anchorCheckout,
      branchName: 'feat/nested'
    })
  }

  it('creates a member whose source is inside the anchor and ignored by it at the same relative path', async () => {
    const ctx = await setup('repos/\n')
    const apiPath = path.join(ctx.metaPath, 'repos', 'api')
    await initRepo(apiPath, {})

    const result = await materialize(ctx, [member('api', apiPath)])

    const nestedCheckout = path.join(ctx.anchorCheckout, 'repos', 'api')
    expect(result.members.find((entry) => entry.memberId === 'api')).toMatchObject({
      checkoutPath: nestedCheckout,
      relativePath: 'meta/repos/api'
    })
    expect((await fs.lstat(path.join(nestedCheckout, '.git'))).isFile()).toBe(true)
    await expect(fs.lstat(path.join(ctx.taskRoot, 'api'))).rejects.toMatchObject({ code: 'ENOENT' })
    const manifest = JSON.parse(
      await fs.readFile(path.join(ctx.taskRoot, '.orca-task-folder.json'), 'utf8')
    )
    expect(
      manifest.members.find((entry: { memberId: string }) => entry.memberId === 'api')
    ).toMatchObject({
      checkoutPath: nestedCheckout,
      relativePath: 'meta/repos/api'
    })
  })

  it.each(['repos/api/\n', 'repos/*/\n'])(
    'nests a member when the anchor rule only matches directories (%j)',
    async (ignoreRules) => {
      const ctx = await setup(ignoreRules)
      const apiPath = path.join(ctx.metaPath, 'repos', 'api')
      await initRepo(apiPath, {})

      const result = await materialize(ctx, [member('api', apiPath)])

      expect(result.members.find((entry) => entry.memberId === 'api')).toMatchObject({
        checkoutPath: path.join(ctx.anchorCheckout, 'repos', 'api'),
        relativePath: 'meta/repos/api'
      })
    }
  )

  it('does not copy anchor include files into a nested member path', async () => {
    const ctx = await setup('repos/\n')
    const apiPath = path.join(ctx.metaPath, 'repos', 'api')
    await initRepo(apiPath, { '.env': 'KEY=1\n' })
    await fs.writeFile(
      path.join(ctx.metaPath, 'orca.yaml'),
      'worktree:\n  include:\n    - repos/./api/.env\n',
      'utf8'
    )

    await materialize(ctx, [member('api', apiPath)])

    await expect(
      fs.lstat(path.join(ctx.anchorCheckout, 'repos', 'api', '.env'))
    ).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('does not stage candidate .gitignore includes into a future nested checkout', async () => {
    const ctx = await setup('repos/\n')
    const apiPath = path.join(ctx.metaPath, 'repos', 'api')
    await initRepo(apiPath, {})
    await fs.mkdir(path.join(ctx.metaPath, 'repos', 'api'), { recursive: true })
    await fs.writeFile(path.join(ctx.metaPath, 'repos', 'api', '.gitignore'), 'blocked/\n', 'utf8')
    await fs.writeFile(
      path.join(ctx.metaPath, 'orca.yaml'),
      'worktree:\n  include:\n    - repos/api/.gitignore\n',
      'utf8'
    )

    await expect(materialize(ctx, [member('api', apiPath)])).resolves.toMatchObject({
      members: expect.arrayContaining([
        expect.objectContaining({
          memberId: 'api',
          checkoutPath: path.join(ctx.anchorCheckout, 'repos', 'api')
        })
      ])
    })
  })

  it('keeps a member flat if an included .gitignore unignores it after copying', async () => {
    const ctx = await setup('repos/*/\n')
    const apiPath = path.join(ctx.metaPath, 'repos', 'api')
    await initRepo(apiPath, {})
    await fs.mkdir(path.join(ctx.metaPath, 'repos'), { recursive: true })
    await fs.writeFile(path.join(ctx.metaPath, 'repos', '.gitignore'), '!api/\n', 'utf8')
    await fs.writeFile(
      path.join(ctx.metaPath, 'orca.yaml'),
      'worktree:\n  include:\n    - repos/.gitignore\n',
      'utf8'
    )

    const result = await materialize(ctx, [member('api', apiPath)])

    expect(result.members.find((entry) => entry.memberId === 'api')).toMatchObject({
      checkoutPath: path.join(ctx.taskRoot, 'api'),
      relativePath: 'api'
    })
  })

  it.each([
    ['the anchor does not ignore the path', 'other/\n', false],
    ['the member is outside the anchor', 'repos/\n', true]
  ])('keeps the flat layout when %s', async (_label, ignoreRules, outside) => {
    const ctx = await setup(ignoreRules)
    const apiPath = outside ? path.join(ctx.root, 'api') : path.join(ctx.metaPath, 'repos', 'api')
    await initRepo(apiPath, {})

    const result = await materialize(ctx, [member('api', apiPath)])

    expect(result.members.find((entry) => entry.memberId === 'api')).toMatchObject({
      checkoutPath: path.join(ctx.taskRoot, 'api'),
      relativePath: 'api'
    })
  })

  it('keeps the flat layout when only the source has the ignore rule uncommitted', async () => {
    const ctx = await setup('other/\n')
    await fs.writeFile(path.join(ctx.metaPath, '.gitignore'), 'other/\nrepos/\n', 'utf8')
    const apiPath = path.join(ctx.metaPath, 'repos', 'api')
    await initRepo(apiPath, {})

    const result = await materialize(ctx, [member('api', apiPath)])

    expect(result.members.find((entry) => entry.memberId === 'api')).toMatchObject({
      checkoutPath: path.join(ctx.taskRoot, 'api')
    })
  })

  it('keeps the anchor when nested member cleanup fails during create rollback', async () => {
    const ctx = await setup('repos/\n')
    const apiPath = path.join(ctx.metaPath, 'repos', 'api')
    await initRepo(apiPath, {})
    const result = await materialize(ctx, [member('api', apiPath)])
    const nestedCheckout = path.join(ctx.anchorCheckout, 'repos', 'api')
    git(apiPath, 'worktree', 'lock', nestedCheckout)
    const removeAnchor = vi.fn(async () => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await rollbackCreatedCompanionMembers({
      taskFolderRoot: ctx.taskRoot,
      members: result.members,
      anchorCheckoutPath: ctx.anchorCheckout,
      force: false,
      removeAnchor
    })
    warn.mockRestore()

    expect(removeAnchor).not.toHaveBeenCalled()
    expect((await fs.lstat(nestedCheckout)).isDirectory()).toBe(true)
    expect((await fs.lstat(ctx.anchorCheckout)).isDirectory()).toBe(true)
  })

  it('keeps both members flat when one nested member sits inside the other', async () => {
    const ctx = await setup('repos/\n')
    const apiPath = path.join(ctx.metaPath, 'repos', 'api')
    const pluginPath = path.join(apiPath, 'plugins', 'web')
    await initRepo(apiPath, {})
    await initRepo(pluginPath, {})

    const result = await materialize(ctx, [member('api', apiPath), member('web', pluginPath)])

    expect(result.members.map((entry) => entry.relativePath)).toEqual(['meta', 'api', 'web'])
  })

  it('removes a nested member before the anchor so its uncommitted work is never deleted unregistered', async () => {
    const ctx = await setup('repos/\n')
    const apiPath = path.join(ctx.metaPath, 'repos', 'api')
    await initRepo(apiPath, {})
    const result = await materialize(ctx, [member('api', apiPath)])
    const nestedCheckout = path.join(ctx.anchorCheckout, 'repos', 'api')
    await fs.writeFile(path.join(nestedCheckout, 'wip.txt'), 'work\n', 'utf8')

    await cleanupCompanionMembersForWorktree({
      taskFolderRoot: ctx.taskRoot,
      members: result.members,
      anchorCheckoutPath: ctx.anchorCheckout,
      force: true,
      nestedOnly: true
    })

    expect(
      execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: apiPath, encoding: 'utf8' })
    ).not.toContain('task/meta/repos/api')
    await expect(fs.lstat(nestedCheckout)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await fs.lstat(ctx.anchorCheckout)).isDirectory()).toBe(true)
    await expect(fs.lstat(path.join(ctx.taskRoot, '.orca-task-folder.json'))).resolves.toBeTruthy()
  })
})
