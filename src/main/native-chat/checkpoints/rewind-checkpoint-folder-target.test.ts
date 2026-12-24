// A checkpoint taken through a drive letter must not overwrite the folder the letter leads to later.
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../../shared/secure-storage/windows-security-addon.test-fixture'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type * as FolderTarget from './rewind-checkpoint-folder-target'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-schema'
import { RewindCheckpointService } from './rewind-checkpoint-service'

installRealWorkerThreadChildProcesses()

const target = vi.hoisted(() => ({ read: async (): Promise<string | null> => null }))
vi.mock('./rewind-checkpoint-folder-target', async (importOriginal) => ({
  ...(await importOriginal<typeof FolderTarget>()),
  readRewindCheckpointFolderTarget: () => target.read()
}))

const actual = await vi.importActual<typeof FolderTarget>('./rewind-checkpoint-folder-target')

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  resetWindowsSecurityLoadForTests()
  vi.unstubAllGlobals()
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

function memoryStorage(): RewindCheckpointStorage {
  let saved: RewindCheckpointRow | null = null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one checkpoint, so these are the operations a capture and a restore use.
  return {
    readOnly: false,
    isClosed: false,
    read: async ({ kind }: { kind: string }) =>
      kind === 'lookup'
        ? saved
        : kind === 'count-session'
          ? 0
          : kind === 'latest-ready'
            ? null
            : [],
    write: async (effect: { kind: string; row?: RewindCheckpointRow }) => {
      saved = effect.row ?? saved
    }
  } as unknown as RewindCheckpointStorage
}

/** A symlink stands in for the drive letter. */
async function checkpointThroughLetter() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-letter-rewind-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const [own, copy, letter] = ['own', 'copy', 'letter'].map((name) => path.join(root, name))
  await mkdir(own)
  await writeFile(path.join(own, 'file.txt'), 'before\n')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: own
    })
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'initial')
  await symlink(own, letter, 'junction')
  const service = new RewindCheckpointService(memoryStorage(), {
    warn: () => {},
    error: () => {}
  })
  const chat = { sessionId: 'chat', itemId: 'message' }
  target.read = async () => '//wsl/ubuntu/home/dev'
  await service.captureTurnBaseline({ ...chat, cwd: letter, wslDistro: null })
  await cp(own, copy, { recursive: true })
  await writeFile(path.join(copy, 'file.txt'), 'other work\n')
  await writeFile(path.join(copy, 'new.txt'), 'other work\n')
  const isWorkspaceBusy = async () => false
  return {
    own,
    letter,
    remap: async () => {
      await rm(letter)
      await symlink(copy, letter, 'junction')
    },
    check: () => service.checkRewindCheckpoint({ ...chat, isWorkspaceBusy }),
    restore: () => service.restoreForRewind({ ...chat, operationId: 'rewind', isWorkspaceBusy }),
    copyFiles: () =>
      Promise.all(['file.txt', 'new.txt'].map((name) => readFile(path.join(copy, name), 'utf8')))
  }
}

it('leaves a copy alone once the drive letter leads to it, however late it changes', async () => {
  const chat = await checkpointThroughLetter()
  await expect(chat.check()).resolves.toEqual({ canRestoreFiles: true })
  await chat.remap()
  target.read = async () => '//wsl/debian/home/dev'
  await expect(chat.check()).resolves.toEqual({ canRestoreFiles: false, reason: 'folder-changed' })
  await expect(chat.restore()).resolves.toEqual({ ok: false, reason: 'folder-changed' })
  // Changed after the restore began: only its check right before writing sees it.
  target.read = vi
    .fn(async () => '//wsl/debian/home/dev')
    .mockResolvedValueOnce('//wsl/ubuntu/home/dev')
  await expect(chat.restore()).resolves.toEqual({ ok: false, reason: 'file-restore-failed' })
  await expect(chat.copyFiles()).resolves.toEqual(['other work\n', 'other work\n'])
})

it('keeps the backup and says where it is when the letter changes between two rounds of writes', async () => {
  const chat = await checkpointThroughLetter()
  await writeFile(path.join(chat.own, 'file.txt'), 'edited\n')
  target.read = vi
    .fn(async () => '//wsl/debian/home/dev')
    .mockResolvedValueOnce('//wsl/ubuntu/home/dev')
    .mockResolvedValueOnce('//wsl/ubuntu/home/dev')
    .mockResolvedValueOnce('//wsl/ubuntu/home/dev')
  const restored = await chat.restore()
  const backupDir = restored.ok ? undefined : restored.partlyRestored?.backupDir
  expect(restored).toMatchObject({ partlyRestored: { folder: chat.letter } })
  await expect(readFile(path.join(chat.own, 'file.txt'), 'utf8')).resolves.toBe('before\n')
  await expect(readFile(path.join(backupDir!, 'blob-1'), 'utf8')).resolves.toBe('edited\n')
})

it('names a kept backup by the share its letter led to', () => {
  expect(
    actual.rewindCheckpointPathOffLetter(
      'w:\\App\\.git\\backup',
      'W:\\App',
      '\\\\wsl.localhost\\Ubuntu\\home\\Dev'
    )
  ).toBe('\\\\wsl.localhost\\Ubuntu\\home\\Dev\\App\\.git\\backup')
})

it.each([
  [
    'another spelling of the share',
    '\\\\wsl$\\Ubuntu\\home\\dev',
    '\\\\WSL.localhost\\ubuntu\\home\\dev\\',
    null
  ],
  ['another share', '\\\\nas\\one', '\\\\nas\\two', 'folder-changed'],
  ['an answer Windows does not give', '\\\\nas\\one', null, 'folder-unverified'],
  ['a mapped letter, on an older checkpoint', null, '\\\\nas\\one', 'folder-changed'],
  ['a folder through subst, on an older checkpoint', null, 'C:\\repos', 'folder-changed'],
  ['a local disk, on an older checkpoint', null, 'Q:', null]
])('restores by where the letter leads: %s', async (_case, before, now, refusal) => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  const read = (answer: string | null) => {
    setWindowsSecurityForTests({
      ...createFakeWindowsSecurity(),
      driveConnectionsAsync: async () => [answer]
    })
    return actual.readRewindCheckpointFolderTarget('Q:\\repo')
  }
  const recorded = before === null ? null : ((await read(before)) ?? null)
  expect(actual.rewindCheckpointFolderRefusal('Q:\\repo', recorded, await read(now))).toBe(refusal)
})
