import { execFileSync } from 'node:child_process'
import { lstat, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type * as MappedDrives from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { RewindCheckpointService } from './rewind-checkpoint-service'
import { sqliteCheckpointStorage } from './rewind-checkpoint-sqlite-storage.test-fixture'

// Linux links as Windows sees them over the \\wsl.localhost share.
const share = vi.hoisted((): { root: string | null } => ({ root: null }))
vi.mock('../../wsl/filesystem/wsl-mapped-drive-last-known-read', async (importOriginal) => ({
  ...(await importOriginal<typeof MappedDrives>()),
  wslMappedDriveDistroForPath: () => (share.root === null ? null : 'Ubuntu')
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
      return actual.rm(file, options)
    }
  }
  return { ...mocked, default: mocked }
})

installRealWorkerThreadChildProcesses()

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  share.root = null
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
      share.root = null
      expect((await lstat(path.join(repo, 'committed-link'))).isSymbolicLink()).toBe(true)
    })
  }
)
