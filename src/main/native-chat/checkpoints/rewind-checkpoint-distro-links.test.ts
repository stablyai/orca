import { execFileSync, spawnSync } from 'node:child_process'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type { WslSpec } from '../../wsl/execution/wsl-runner'
import type * as MappedDrives from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import {
  createDistroLinks,
  readDistroLinks,
  removeDistroLinks
} from './git/git-checkpoint-distro-links'
import type * as PathContainment from './git/git-checkpoint-path-containment'
import { RewindCheckpointService } from './rewind-checkpoint-service'
import { sqliteCheckpointStorage } from './rewind-checkpoint-sqlite-storage.test-fixture'

// Linux links as Windows sees them over the \\wsl.localhost share.
const share = vi.hoisted((): { root: string | null } => ({ root: null }))
vi.mock('../../wsl/filesystem/wsl-mapped-drive-last-known-read', async (importOriginal) => ({
  ...(await importOriginal<typeof MappedDrives>()),
  wslMappedDriveDistroForPath: () => (share.root === null ? null : 'Ubuntu')
}))
vi.mock('./git/git-checkpoint-path-containment', async (importOriginal) => ({
  ...(await importOriginal<typeof PathContainment>()),
  distroPathOf: (file: string) => ({ distro: 'Ubuntu', linuxPath: file })
}))
// This computer's own shell stands in for the distro's.
type Distro = {
  calls: number
  stopsAfter: number
  /** How the removal ends: with its answer, or at the time limit with or without proof of its end. */
  removal: 'answers' | 'times out' | 'may go on'
}
const distro = vi.hoisted((): Distro => ({
  calls: 0,
  stopsAfter: Infinity,
  removal: 'answers'
}))
vi.mock('../../wsl/execution/wsl-runner', () => ({
  runWslProcess: async ({ script, args = [], input }: WslSpec) => {
    distro.calls++
    // Nothing is left running after `spawnSync`, and macOS has no /proc to prove it.
    if (script?.includes('/proc/') && distro.calls <= distro.stopsAfter) {
      return {
        code: distro.removal === 'may go on' ? 1 : 0,
        stdout: '',
        stderr: '',
        timedOut: false
      }
    }
    const { status, stdout, stderr } = spawnSync(
      distro.calls > distro.stopsAfter ? 'false' : 'sh',
      ['-c', script ?? '', '--', ...args],
      { input, encoding: 'utf8' }
    )
    const timedOut = distro.removal !== 'answers' && args.join().includes('rm -f --')
    return { code: status, stdout, stderr, timedOut }
  }
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const refuseLink = async (file: string) => {
    if (share.root !== null && file.startsWith(share.root)) {
      const info = await actual.lstat(file).catch(() => null)
      if (info?.isSymbolicLink()) {
        throw Object.assign(new Error(`EISDIR: ${file}`), { code: 'EISDIR' })
      }
    }
  }
  const mocked = {
    ...actual,
    lstat: async (file: string, options: { bigint: true }) => {
      await refuseLink(file)
      return actual.lstat(file, options)
    },
    readlink: async (file: string) => {
      await refuseLink(file)
      return actual.readlink(file)
    },
    rm: async (file: string, options: { force: boolean }) => {
      await refuseLink(file)
      const below = await actual.readdir(file, { recursive: true }).catch(() => [])
      await Promise.all(below.map((entry) => refuseLink(path.join(file, entry))))
      return actual.rm(file, options)
    }
  }
  return { ...mocked, default: mocked }
})

installRealWorkerThreadChildProcesses()

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  share.root = null
  distro.calls = 0
  distro.stopsAfter = Infinity
  distro.removal = 'answers'
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function createChat() {
  const repo = await mkdtemp(path.join(tmpdir(), 'orca-distro-links-'))
  cleanups.push(() => rm(repo, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], {
      cwd: repo
    })
  await writeFile(path.join(repo, 'tracked.txt'), 'v1\n')
  await symlink('tracked.txt', path.join(repo, 'committed-link'))
  git('init', '--quiet')
  git('add', '.')
  git('commit', '--quiet', '-m', 'initial')
  const { db, storage } = sqliteCheckpointStorage()
  cleanups.push(() => db.close())
  const service = new RewindCheckpointService(storage, { warn: () => {}, error: () => {} })
  const item = { sessionId: 'sess-1', itemId: 'orca:send:m1' }
  return {
    repo,
    git,
    capture: () => service.captureTurnBaseline({ ...item, cwd: repo, wslDistro: null }),
    rewind: () => {
      share.root = repo
      return service.restoreForRewind({
        ...item,
        operationId: 'op-1',
        isWorkspaceBusy: async () => false
      })
    }
  }
}

// Creating a symlink on Windows needs extra permissions.
describe.skipIf(process.platform === 'win32')(
  'a rewind in a distro folder with Linux links',
  () => {
    it('works with a committed link while the user has an older untracked file', async () => {
      const { repo, capture, rewind } = await createChat()
      const exclude = path.join(repo, '.git', 'info', 'exclude')
      await writeFile(exclude, 'notes.txt\n')
      const notes = path.join(repo, 'notes.txt')
      await writeFile(notes, 'user text\n')
      await utimes(notes, 1_700_000_000, 1_700_000_000)
      await capture()
      await writeFile(exclude, '')
      await writeFile(path.join(repo, 'tracked.txt'), 'agent\n')

      await expect(rewind()).resolves.toEqual({ ok: true })
      expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('v1\n')
      expect(await readFile(notes, 'utf8')).toBe('user text\n')
      expect(distro.calls).toBe(0)
      share.root = null
      expect((await lstat(path.join(repo, 'committed-link'))).isSymbolicLink()).toBe(true)
    })
  }
)

const old = 1_700_000_000
const hasGnuTools = spawnSync('sh', ['-c', 'stat -c %Y / && ln --version']).status === 0

// The scripts are for Linux.
describe.skipIf(!hasGnuTools)('Linux links that the agent or the user made', () => {
  it('removes what the agent linked and keeps an older link of the user', async () => {
    const { repo, git, capture, rewind } = await createChat()
    const exclude = path.join(repo, '.git', 'info', 'exclude')
    await writeFile(exclude, 'user-link\n')
    await symlink('nowhere', path.join(repo, 'user-link'))
    await capture()
    await writeFile(exclude, '')
    await mkdir(path.join(repo, 'new'))
    await Promise.all([
      symlink('tracked.txt', path.join(repo, 'agent-link')),
      symlink('nowhere', path.join(repo, 'agent dangling\'s "link"')),
      symlink('agent-loop', path.join(repo, 'agent-loop')),
      symlink('..', path.join(repo, 'new', 'link')),
      writeFile(path.join(repo, 'tracked.txt'), 'agent\n')
    ])

    await expect(rewind()).resolves.toEqual({ ok: true })
    share.root = null
    expect((await readdir(repo)).toSorted()).toEqual([
      '.git',
      'committed-link',
      'tracked.txt',
      'user-link'
    ])
    expect(git('status', '--porcelain').toString()).toBe('?? user-link\n')
  })

  it('leaves no backup behind after it moved a folder with links away', async () => {
    const { repo, capture, rewind } = await createChat()
    await capture()
    await mkdir(path.join(repo, 'new'))
    await writeFile(path.join(repo, 'new', 'a.txt'), 'agent\n')
    await symlink('a.txt', path.join(repo, 'new', 'link'))

    await expect(rewind()).resolves.toEqual({ ok: true })
    share.root = null
    expect((await readdir(repo)).toSorted()).toEqual(['.git', 'committed-link', 'tracked.txt'])
    const inGit = await readdir(path.join(repo, '.git'))
    expect(inGit.filter((name) => name.startsWith('orca-rewind-backup'))).toEqual([])
  })

  it('puts links and a file in place of a link back when the rewind fails', async () => {
    const { repo, git, capture, rewind } = await createChat()
    await symlink('tracked.txt', path.join(repo, 'second-link'))
    await writeFile(path.join(repo, 'z.txt'), 'z\n')
    await writeFile(path.join(repo, '.gitattributes'), 'z.txt filter=broken\n')
    await capture()
    await rm(path.join(repo, 'committed-link'))
    await writeFile(path.join(repo, 'committed-link'), 'agent\n')
    await rm(path.join(repo, 'second-link'))
    await symlink('elsewhere', path.join(repo, 'second-link'))
    await writeFile(path.join(repo, 'z.txt'), 'agent\n')
    git('config', 'filter.broken.smudge', 'exit 1')
    git('config', 'filter.broken.clean', 'cat')
    git('config', 'filter.broken.required', 'true')

    await expect(rewind()).resolves.toEqual({ ok: false, reason: 'file-restore-failed' })
    share.root = null
    expect(await readFile(path.join(repo, 'committed-link'), 'utf8')).toBe('agent\n')
    expect(await readlink(path.join(repo, 'second-link'))).toBe('elsewhere')
    expect(await readFile(path.join(repo, 'z.txt'), 'utf8')).toBe('agent\n')
  })

  it.each([0, 1, 2])('changes nothing when the distro stops after %s calls', async (calls) => {
    const { repo, capture, rewind } = await createChat()
    await capture()
    await symlink('nowhere', path.join(repo, 'agent-link'))
    await writeFile(path.join(repo, 'tracked.txt'), 'agent\n')
    distro.stopsAfter = calls

    await expect(rewind()).resolves.toMatchObject({ ok: false, reason: 'file-restore-failed' })
    share.root = null
    expect(await readlink(path.join(repo, 'agent-link'))).toBe('nowhere')
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('agent\n')
  })

  it.each(['times out', 'may go on'] as const)(
    'keeps the backup and says so when the removal %s',
    async (removal) => {
      const { repo, capture, rewind } = await createChat()
      await capture()
      await symlink('nowhere', path.join(repo, 'agent-link'))
      await symlink('nowhere', path.join(repo, 'agent-link-2'))
      distro.removal = removal
      const outcome = await rewind()
      share.root = null
      expect(outcome).toMatchObject({ ok: false, reason: 'file-restore-failed' })
      const backupDir = 'partlyRestored' in outcome ? outcome.partlyRestored?.backupDir : undefined
      expect(await readFile(path.join(backupDir ?? '', 'files.txt'), 'utf8')).toMatch(
        /^\(link to nowhere\): .*agent-link$/m
      )
      const back = (await readdir(repo)).filter((name) => name.startsWith('agent-link'))
      expect(back).toHaveLength(removal === 'times out' ? 2 : 0)
    }
  )

  it('only touches the recorded link, in a folder that is not a link', async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-distro-links-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    await mkdir(path.join(root, 'real'))
    await symlink('real', path.join(root, 'alias'))
    await symlink('target\n', path.join(root, 'real', '-n it\'s "$(x)"\n'))
    const link = path.join(root, 'real', '-n it\'s "$(x)"\n')
    const aliased = path.join(root, 'alias', '-n it\'s "$(x)"\n')
    const at = (hostPath: string, target: string) => [
      { hostPath, link: { target, modified: `${old}.5` } }
    ]

    expect((await readDistroLinks([link, root])).get(link)?.target).toBe('target\n')
    await expect(removeDistroLinks(at(link, 'target'), root)).rejects.toThrow()
    await expect(removeDistroLinks(at(aliased, 'target\n'), root)).rejects.toThrow()
    expect(await readlink(link)).toBe('target\n')
    await removeDistroLinks(at(link, 'target\n'), root)
    expect(await readdir(path.join(root, 'real'))).toEqual([])

    await expect(createDistroLinks(at(aliased, 'x'))).rejects.toThrow()
    await expect(createDistroLinks(at(path.join(root, 'real'), 'x'))).rejects.toThrow()
    expect(await readdir(path.join(root, 'real'))).toEqual([])
    await createDistroLinks(at(link, 'target\n'))
    expect((await lstat(link)).mtimeMs).toBe(old * 1000 + 500)
  })
})
