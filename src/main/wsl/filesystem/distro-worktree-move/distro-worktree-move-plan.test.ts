// Real Git on both sides: a POSIX path stands in for the distro, its repo for the one on the drive.
import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { checkWorktreeFolder } from '../../../git/worktrees/removal/worktree-git-file-link'
import { readWorktreeLinks } from '../../../git/worktrees/removal/worktree-prune-guard'
import { checkDistroWorktree, type DistroWorktreeCheckDeps } from './distro-worktree-move-check'
import { checkDistroWorktrees, planDistroWorktreeMoves } from './distro-worktree-move-plan'
import { findCheckoutProblem, parseIndexEntries } from './windows-checkout-fit'

const run = promisify(execFile)
const project: Project = {
  id: 'p',
  displayName: 'app',
  badgeColor: 'blue',
  sourceRepoIds: ['r'],
  createdAt: 0,
  updatedAt: 0
}
const folder: Repo = { id: 'r', path: '', displayName: 'app', badgeColor: 'blue', addedAt: 0 }
const TARGET = 'C:\\orca\\app\\feat'

let root: string
let repo: string
let worktree: string
let deps: DistroWorktreeCheckDeps

const git = async (args: string[], cwd: string): Promise<string> =>
  (
    await run('git', args, {
      cwd,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
        GIT_CONFIG_NOSYSTEM: '1'
      }
    })
  ).stdout

const write = async (file: string, text: string): Promise<void> => {
  await mkdir(dirname(join(worktree, file)), { recursive: true })
  await writeFile(join(worktree, file), text)
}
const commitAll = async (): Promise<void> => {
  await git(['add', '-A'], worktree)
  await git(['commit', '-qm', 'more'], worktree)
}
const check = () =>
  checkDistroWorktree(deps, {
    repoPath: repo,
    entry: join(repo, '.git', 'worktrees', 'feat'),
    path: worktree,
    recordedPaths: [worktree]
  })
const blocker = async (): Promise<unknown> => {
  const result = await check()
  return result.canMove ? 'can move' : result.blocker
}

// Git for Windows writes drive links, so there the fixture has no worktree WSL Git made.
describe.skipIf(process.platform === 'win32')('a worktree in the distro', () => {
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'distro-worktree-')))
    repo = join(root, 'app')
    worktree = join(root, 'home', 'feat')
    await writeFile(
      join(root, 'gitconfig'),
      '[user]\n\tname = t\n\temail = t@example.com\n[core]\n\tsymlinks = true\n'
    )
    await git(['init', '-q', '-b', 'main', repo], root)
    await writeFile(join(repo, '.gitignore'), '.env\nnode_modules/\n')
    await writeFile(join(repo, 'a.txt'), 'a')
    await git(['add', '-A'], repo)
    await git(['commit', '-qm', 'first'], repo)
    await git(['worktree', 'add', '-q', '-b', 'feat', worktree], repo)
    deps = {
      runWindowsGit: git,
      runDistroGit: git,
      checkDistroFolder: checkWorktreeFolder,
      drivePathOf: () => null,
      pickTarget: async () => ({ path: TARGET }),
      canCreateSymlinks: async () => true
    }
  })

  afterEach(() => rm(root, { recursive: true, force: true }))

  it('can move with its branch and commit, and names what only the old folder has', async () => {
    await write('.env', 'SECRET=1')
    await write('node_modules/x/index.js', '')
    const commit = (await git(['rev-parse', 'HEAD'], worktree)).trim()
    const readIndex = () => readFile(join(repo, '.git', 'worktrees', 'feat', 'index'), 'hex')
    const before = await readIndex()
    expect(await check()).toEqual({
      path: worktree,
      canMove: true,
      branch: 'refs/heads/feat',
      commit,
      targetPath: TARGET,
      onlyInOldFolder: { names: ['.env', 'node_modules/'], total: 2 }
    })
    expect(await readIndex()).toBe(before)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['a changed file', () => write('a.txt', 'b')],
    [
      'a staged file',
      async () => {
        await write('new.txt', '')
        await git(['add', 'new.txt'], worktree)
      }
    ],
    [
      'an untracked file the user has Git hide from status',
      async () => {
        await git(['config', 'status.showUntrackedFiles', 'no'], repo)
        await write('new.txt', '')
      }
    ]
  ])('stays with %s', async (_name, change) => {
    await change()
    expect(await blocker()).toEqual({ kind: 'uncommitted-changes' })
  })

  it('stays when Git was told not to look at a file', async () => {
    await git(['update-index', '--assume-unchanged', 'a.txt'], worktree)
    await write('a.txt', 'hidden')
    expect(await blocker()).toEqual({ kind: 'hidden-changes', path: 'a.txt' })
    await git(['update-index', '--no-assume-unchanged', 'a.txt'], worktree)
    await git(['update-index', '--skip-worktree', 'a.txt'], worktree)
    expect(await blocker()).toEqual({ kind: 'hidden-changes', path: 'a.txt' })
  })

  it('names a hidden change before what is answered with git worktree remove, which deletes it', async () => {
    const commit = (await git(['rev-parse', 'HEAD'], worktree)).trim()
    await git(['update-index', '--add', '--cacheinfo', `160000,${commit},lib`], worktree)
    await git(['commit', '-qm', 'submodule'], worktree)
    await mkdir(join(worktree, 'lib'), { recursive: true })
    await git(['config', 'extensions.worktreeConfig', 'true'], repo)
    await git(['config', '--worktree', 'user.email', 'other@example.com'], worktree)
    // Its removal takes `--force`, which the other answers don't mention.
    expect(await blocker()).toEqual({ kind: 'submodules' })
    await git(['update-index', '--assume-unchanged', 'a.txt'], worktree)
    expect(await blocker()).toEqual({ kind: 'hidden-changes', path: 'a.txt' })
    await git(['update-index', '--no-assume-unchanged', 'a.txt'], worktree)
    await git(['reset', '-q', '--hard', commit], worktree)
    expect(await blocker()).toEqual({ kind: 'worktree-config' })
    await git(['update-index', '--skip-worktree', 'a.txt'], worktree)
    expect(await blocker()).toEqual({ kind: 'hidden-changes', path: 'a.txt' })
  })

  it('stays in the middle of a merge or a bisect, with nothing left to commit', async () => {
    await git(['commit', '-q', '--allow-empty', '-m', 'on main'], repo)
    await git(['commit', '-q', '--allow-empty', '-m', 'on feat'], worktree)
    await git(['merge', '--no-commit', '--no-ff', 'main'], worktree)
    expect(await blocker()).toEqual({ kind: 'operation-in-progress', operation: 'merge' })
    await git(['merge', '--abort'], worktree)
    await git(['bisect', 'start'], worktree)
    expect(await blocker()).toEqual({ kind: 'operation-in-progress', operation: 'bisect' })
  })

  it('is not moved while it can not be told whether a sequence is paused', async () => {
    // Unreadable for root as well, unlike a file mode.
    await mkdir(join(repo, '.git', 'worktrees', 'feat', 'sequencer', 'todo'), { recursive: true })
    await expect(check()).rejects.toThrow('EISDIR')
  })

  it('moves a detached HEAD only while a branch or tag holds its commit', async () => {
    await git(['checkout', '-q', '--detach'], worktree)
    expect(await check()).toMatchObject({ canMove: true, branch: null })
    await git(['commit', '-q', '--allow-empty', '-m', 'loose'], worktree)
    expect(await blocker()).toEqual({ kind: 'unsaved-commits' })
  })

  it('stays for submodules, LFS, other content filters, sparse checkout and its own config', async () => {
    const commit = (await git(['rev-parse', 'HEAD'], worktree)).trim()
    await git(['update-index', '--add', '--cacheinfo', `160000,${commit},lib`], worktree)
    await git(['commit', '-qm', 'submodule'], worktree)
    await mkdir(join(worktree, 'lib'))
    expect(await blocker()).toEqual({ kind: 'submodules' })
    await git(['reset', '-q', '--hard', commit], worktree)

    await write('.gitattributes', '*.bin -filter\n*.psd filter=lfs diff=lfs merge=lfs -text\n')
    await write('a.bin', '')
    // The main checkout's own attributes say nothing about this worktree.
    await writeFile(join(repo, '.gitattributes'), '*.txt filter=main\n')
    await commitAll()
    expect(await blocker()).toBe('can move')
    await write('a.psd', '')
    await commitAll()
    expect(await blocker()).toEqual({ kind: 'lfs' })
    await mkdir(join(repo, '.git', 'info'), { recursive: true })
    await writeFile(join(repo, '.git', 'info', 'attributes'), 'a.txt filter=crypt\n')
    expect(await blocker()).toEqual({ kind: 'content-filter' })
    await rm(join(repo, '.git', 'info', 'attributes'))
    await git(['reset', '-q', '--hard', commit], worktree)

    await git(['sparse-checkout', 'set', 'src'], worktree)
    expect(await blocker()).toEqual({ kind: 'sparse-checkout' })
    await git(['sparse-checkout', 'disable'], worktree)
    expect(await blocker()).toBe('can move')
    await git(['config', '--worktree', 'user.email', 'other@example.com'], worktree)
    expect(await blocker()).toEqual({ kind: 'worktree-config' })
  })

  it.each(['the distro', 'Windows'])(
    'stays for a filter from the attributes file of the user in %s, with colours on',
    async (side) => {
      await writeFile(join(root, 'attributes'), '*.txt filter=lfs\n')
      const asUser = (args: string[], cwd: string) =>
        git(
          [
            '-c',
            `core.attributesFile=${join(root, 'attributes')}`,
            '-c',
            'color.ui=always',
            ...args
          ],
          cwd
        )
      deps[side === 'Windows' ? 'runWindowsGit' : 'runDistroGit'] = asUser
      expect(await blocker()).toEqual({ kind: 'lfs' })
    }
  )

  it('stays with an executable file while Git compares file modes', async () => {
    await write('run.sh', '')
    await git(['add', 'run.sh'], worktree)
    await git(['update-index', '--chmod=+x', 'run.sh'], worktree)
    await git(['commit', '-qm', 'script'], worktree)
    await git(['checkout', '-q', '--', 'run.sh'], worktree)
    for (const change of [
      ['core.filemode', 'true'],
      ['--unset', 'core.filemode']
    ]) {
      await git(['config', ...change], repo)
      expect(await blocker()).toEqual({ kind: 'executable-file', path: 'run.sh' })
    }
    await git(['config', 'core.filemode', 'false'], repo)
    expect(await check()).toMatchObject({ canMove: true })
  })

  it('stays while it is locked', async () => {
    await git(['worktree', 'lock', worktree], repo)
    expect(await blocker()).toEqual({ kind: 'locked' })
  })

  it('stays with an untracked file whose name differs from a tracked one only by case', async (test) => {
    await write('A.TXT', 'other')
    test.skip((await readFile(join(worktree, 'a.txt'), 'utf8')) === 'other', 'ignores case')
    await git(['config', 'core.ignorecase', 'true'], repo)
    expect(await blocker()).toEqual({ kind: 'uncommitted-changes' })
  })

  it('knows its record by the drive path the distro mounts it at', async () => {
    const mount = join(root, 'mnt')
    await symlink(repo, mount)
    await writeFile(join(worktree, '.git'), `gitdir: ${mount}/.git/worktrees/feat\n`)
    expect(await blocker()).toEqual({ kind: 'other-repo' })
    deps.drivePathOf = (path) => path.replace(mount, repo)
    expect(await blocker()).toBe('can move')
  })

  it('stays when its folder is gone or belongs to another record', async () => {
    await writeFile(
      join(worktree, '.git'),
      `gitdir: ${join(root, 'other', '.git', 'worktrees', 'x')}\n`
    )
    expect(await blocker()).toEqual({ kind: 'other-repo' })
    await rm(worktree, { recursive: true })
    expect(await blocker()).toEqual({ kind: 'folder-missing' })
  })

  describe('in the plan', () => {
    let taken: string[]
    let saved: PersistedState
    let planDeps: Parameters<typeof planDistroWorktreeMoves>[0]
    const plan = () => planDistroWorktreeMoves(planDeps, 'p')

    beforeEach(async () => {
      await git(['worktree', 'add', '-q', '-b', 'two', join(root, 'other', 'feat')], repo)
      taken = []
      saved = getDefaultPersistedState('/home/me')
      // The catalog names a drive folder; both Gits run in the fixture's.
      const drive = 'C:\\app'
      planDeps = {
        ...deps,
        getProjects: () => [project],
        getRepos: () => [{ ...folder, path: drive }],
        resolveRuntime: () => ({
          status: 'resolved',
          runtime: {
            kind: 'wsl',
            hostPlatform: 'wsl',
            projectId: 'p',
            distro: 'Ubuntu',
            reason: 'project-override',
            cacheKey: ''
          }
        }),
        runWindowsGit: (args, cwd) => git(args, cwd === drive ? repo : cwd),
        readDistroState: async () => 'running',
        runDistroGit: vi.fn((_distro, args, cwd) => git(args, cwd)),
        checkDistroFolder: vi.fn((_distro, path) => checkWorktreeFolder(path)),
        askDistroFolder: async () => 'not-own',
        readWorktreeRecords: () => readWorktreeLinks(join(repo, '.git', 'worktrees')),
        newWorktreePath: (_repo, name) => `C:\\orca\\app\\${name}`,
        isTaken: async (_repo, path) => taken.includes(path),
        listChats: async () => [],
        readSavedState: () => saved
      }
    })

    it('names the chats saved for its worktrees, in any spelling of the share', async () => {
      const share = (host: string, path: string) => `${host}${path.replaceAll('/', '\\')}`
      const chat = (sessionId: string, id: string) => ({ sessionId, workspaceId: id, name: null })
      const id = `r::${share('\\\\wsl.localhost\\Ubuntu', worktree)}`
      planDeps.listChats = async () => [
        { ...chat('open', id), name: 'Fix login' },
        chat('closed', `r::${share('\\\\wsl$\\ubuntu', worktree)}`),
        chat('other distro', `r::${share('\\\\wsl.localhost\\Debian', worktree)}`),
        chat('other repo', `other::${share('\\\\wsl.localhost\\Ubuntu', worktree)}`),
        chat('main checkout', 'r::C:\\app')
      ]
      saved.workspaceSession.unifiedTabs = {
        [id]: [
          {
            id: 'tab',
            entityId: 'open',
            groupId: 'g',
            worktreeId: id,
            contentType: 'agent-session',
            label: '',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      }
      const result = await plan()
      expect(result.outcome === 'checked' && result.chats).toEqual([
        { path: worktree, name: 'Fix login', isOpen: true },
        { path: worktree, name: null, isOpen: false }
      ])
      planDeps.listChats = async () => {
        throw new Error('locked')
      }
      expect(await plan()).toMatchObject({ outcome: 'checked', chats: null })
    })

    it('names other checkouts Orca knows inside a folder', async () => {
      const share = (path: string) => `\\\\wsl.localhost\\Ubuntu${path.replaceAll('/', '\\')}`
      saved.repos = [`${worktree}/vendor/lib`, `${worktree}-2`].map((path) => ({
        ...folder,
        id: path,
        path: share(path)
      }))
      expect(await plan()).toMatchObject({ nestedCheckouts: [`${worktree}/vendor/lib`] })
    })

    it('checks every repo of the project, each for a folder of its own', async () => {
      planDeps.getProjects = () => [{ ...project, sourceRepoIds: ['r', 'r2'] }]
      planDeps.getRepos = () => ['r', 'r2'].map((id) => ({ ...folder, id, path: `C:\\${id}` }))
      planDeps.runWindowsGit = (args, cwd) => git(args, cwd.startsWith('C:') ? repo : cwd)
      const result = await plan()
      expect(
        result.outcome === 'checked' &&
          new Set(result.worktrees.map((entry) => entry.canMove && entry.targetPath)).size
      ).toBe(4)
    })

    it('checks a worktree once for two repos on the same Git folder', async () => {
      planDeps.getProjects = () => [{ ...project, sourceRepoIds: ['linked', 'r'] }]
      planDeps.getRepos = () => ['linked', 'r'].map((id) => ({ ...folder, id, path: `C:\\${id}` }))
      planDeps.runWindowsGit = async (args, cwd) =>
        args.includes('--git-common-dir')
          ? 'C:\\r\\.git\n'
          : git(args, cwd.startsWith('C:') ? repo : cwd)
      const checks = await checkDistroWorktrees(planDeps, 'p')
      const found = checks.outcome === 'checked' ? checks.worktrees : []
      expect(found.map(({ repoIds }) => repoIds)).toEqual([
        ['linked', 'r'],
        ['linked', 'r']
      ])
      expect(new Set(found.map(({ check }) => check.path)).size).toBe(2)
    })

    it('leaves out a worktree the distro reaches on a Windows drive', async () => {
      planDeps.drivePathOf = (_distro, path) =>
        path.startsWith(join(root, 'other')) ? 'D:\\feat' : null
      const result = await plan()
      expect(result.outcome === 'checked' && result.worktrees.map(({ path }) => path)).toEqual([
        worktree
      ])
    })

    it('checks one the distro has itself where an unmounted drive would be', async () => {
      planDeps.drivePathOf = () => 'D:\\feat'
      planDeps.askDistroFolder = async (_distro, path) => (path === worktree ? 'own' : 'not-own')
      const result = await plan()
      expect(result.outcome === 'checked' && result.worktrees.map(({ path }) => path)).toEqual([
        worktree
      ])
    })

    it('fails while the distro can’t place one, instead of leaving it out or behind', async () => {
      planDeps.drivePathOf = () => 'D:\\feat'
      planDeps.askDistroFolder = async (_distro, path) =>
        path === worktree ? 'unknown' : 'not-own'
      await expect(plan()).rejects.toThrow(worktree)
    })

    it('names a worktree inside the folder, also one Git for Windows made', async () => {
      const nested = join(worktree, 'node_modules', 'n')
      await git(['worktree', 'add', '-q', '-b', 'n', nested], repo)
      const outer = async () => {
        const result = await plan()
        return result.outcome === 'checked'
          ? result.worktrees.find(({ path }) => path === worktree)
          : result
      }
      const stays = {
        path: worktree,
        canMove: false,
        blocker: { kind: 'worktree-inside', path: nested }
      }
      expect(await outer()).toEqual(stays)
      const record = join(repo, '.git', 'worktrees', 'n', 'gitdir')
      for (const link of [`//wsl.localhost/ubuntu${nested}/.git`, `../../../..${nested}/.git`]) {
        await writeFile(record, `${link}\n`)
        expect(await outer()).toEqual(stays)
      }
      await writeFile(record, `//wsl.localhost/Debian${nested}/.git\n`)
      expect(await outer()).toMatchObject({ canMove: true })
    })

    it('knows nothing while the records cannot be read', async () => {
      const records = join(repo, '.git', 'worktrees')
      await rm(records, { recursive: true })
      await symlink('worktrees', records)
      expect(await plan()).toEqual({ outcome: 'records-unreadable' })
    })

    it.each([
      ['2.32.1.windows.1', { outcome: 'windows-git-too-old', version: '2.32.1.windows.1' }],
      ['2.33.0.windows.1', { outcome: 'checked' }]
    ])('says before the move whether Git for Windows %s can make it', async (version, expected) => {
      const { runWindowsGit } = planDeps
      planDeps.runWindowsGit = async (args, cwd) =>
        args[0] === '--version' ? `git version ${version}\n` : runWindowsGit(args, cwd)
      expect(await plan()).toMatchObject(expected)
    })

    it('stays when new worktrees of the project do not go to a Windows drive', async () => {
      planDeps.newWorktreePath = (_repo, name) => `\\\\server\\share\\${name}`
      const result = await plan()
      expect(result.outcome === 'checked' && result.worktrees[0]).toMatchObject({
        blocker: { kind: 'target-not-on-windows-drive' }
      })
    })

    it('gives each worktree its own free folder', async () => {
      taken = ['C:\\orca\\app\\feat']
      const result = await plan()
      expect(
        result.outcome === 'checked' &&
          result.worktrees.map((entry) => entry.canMove && entry.targetPath).toSorted()
      ).toEqual(['C:\\orca\\app\\feat-2', 'C:\\orca\\app\\feat-3'])
      expect(await readdir(root)).not.toContain('orca')
    })

    it('checks one worktree again for the folder it was confirmed with', async () => {
      const again = async (targetPath: string) => {
        const confirmed = new Map([[worktree, targetPath]])
        const result = await checkDistroWorktrees(planDeps, 'p', confirmed, worktree)
        return result.outcome === 'checked' ? result : null
      }
      const second = 'C:\\orca\\app\\feat-2'
      const free = await again(second)
      expect(free?.worktrees).toMatchObject([
        {
          entry: join(repo, '.git', 'worktrees', 'feat'),
          check: { path: worktree, canMove: true, targetPath: second }
        }
      ])
      expect(free?.recordedPaths).toHaveLength(2)
      taken = [second]
      expect((await again(second))?.worktrees).toMatchObject([
        { check: { blocker: { kind: 'no-free-folder' } } }
      ])
      expect((await again('C:\\elsewhere\\feat'))?.worktrees).toMatchObject([
        { check: { blocker: { kind: 'no-free-folder' } } }
      ])
    })

    it.each(['stopped', 'unverifiable'] as const)(
      'touches nothing in a %s distro',
      async (state) => {
        planDeps.readDistroState = async () => state
        expect(await plan()).toEqual({ outcome: `distro-${state}`, distro: 'Ubuntu' })
        expect(planDeps.runDistroGit).not.toHaveBeenCalled()
        expect(planDeps.checkDistroFolder).not.toHaveBeenCalled()
      }
    )

    it('says the distro stopped when it does so during the last check', async () => {
      let reads = 0
      planDeps.readDistroState = async () => (reads++ < 3 ? 'running' : 'stopped')
      planDeps.runDistroGit = async () => {
        throw new Error('stopped')
      }
      expect(await plan()).toEqual({ outcome: 'distro-stopped', distro: 'Ubuntu' })
    })

    it('blocks a worktree it could not check, and goes on with the next', async () => {
      planDeps.runDistroGit = async (_distro, args, cwd) => {
        if (cwd === worktree) {
          throw new Error('git failed')
        }
        return git(args, cwd)
      }
      const result = await plan()
      expect(result.outcome === 'checked' && result.worktrees).toEqual(
        expect.arrayContaining([
          { path: worktree, canMove: false, blocker: { kind: 'check-failed' } },
          expect.objectContaining({ canMove: true, branch: 'refs/heads/two' })
        ])
      )
    })
  })
})

describe('what Git for Windows can check out', () => {
  const entries = (...rows: string[]) =>
    parseIndexEntries(rows.map((row) => `H ${row.replace(' ', ' 0123 0\t')}\0`).join(''))
  const problem = (rows: string[], able: Partial<Parameters<typeof findCheckoutProblem>[2]> = {}) =>
    findCheckoutProblem(entries(...rows), TARGET, {
      longPaths: false,
      symlinks: false,
      fileModes: false,
      ...able
    })

  it.each(['aux', 'src/NUL.txt', 'src/com1/x', 'ends.', 'ends /x', 'a:b', 'a\\b', 'what?'])(
    'not the name %j',
    (path) => {
      expect(problem([`100644 ${path}`])).toEqual({ kind: 'name-not-allowed', path })
    }
  )

  it('not two names that differ only by letter case, also as folders', () => {
    expect(problem(['100644 README', '100644 readme'])).toEqual({
      kind: 'names-differ-by-case',
      paths: ['README', 'readme']
    })
    expect(problem(['100644 Src/a', '100644 src/b'])).toEqual({
      kind: 'names-differ-by-case',
      paths: ['Src', 'src']
    })
    expect(problem(['100644 src/a', '100644 src/b', '100644 auxiliary/.env'])).toBeNull()
  })

  it('a symlink only where Windows can create one', () => {
    expect(problem(['120000 link'])).toEqual({ kind: 'symlinks', path: 'link' })
    expect(problem(['120000 link'], { symlinks: true })).toBeNull()
  })

  it('a path up to the Windows limit, or any with long paths on', () => {
    const file = (length: number): string => {
      const folder = 'd'.repeat(200)
      return `100644 ${folder}/${'f'.repeat(length - TARGET.length - folder.length - 2)}`
    }
    expect(problem([file(259)])).toBeNull()
    expect(problem([file(260)])).toMatchObject({ kind: 'path-too-long' })
    expect(problem([file(260)], { longPaths: true })).toBeNull()
    expect(problem([`100644 ${'d'.repeat(247 - TARGET.length)}/f`])).toMatchObject({
      kind: 'path-too-long'
    })
  })
})
