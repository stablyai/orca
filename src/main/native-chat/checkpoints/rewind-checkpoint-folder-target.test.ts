// A checkpoint taken through a drive letter must not overwrite the folder the letter leads to later.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '#shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '#shared/secure-storage/windows-security-addon.test-fixture'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { RawWorkspaceBackup } from './git/git-checkpoint-raw-backup'
import type * as FolderTarget from './rewind-checkpoint-folder-target'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-schema'
import { RewindCheckpointService } from './rewind-checkpoint-service'

installRealWorkerThreadChildProcesses()

const target = vi.hoisted(() => ({ read: async (): Promise<string | null | undefined> => null }))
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
async function checkpointThroughLetter(ledTo: string | null = '//wsl/ubuntu/home/dev') {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-letter-rewind-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const [main, own, sibling, letter] = ['main', 'own', 'sibling', 'letter'].map((name) =>
    path.join(root, name)
  )
  await mkdir(main)
  await writeFile(path.join(main, 'file.txt'), 'before\n')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: main
    })
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'initial')
  git('worktree', 'add', '-q', '-b', 'own', own)
  git('worktree', 'add', '-q', '-b', 'sibling', sibling)
  await symlink(own, letter, 'junction')
  const service = new RewindCheckpointService(memoryStorage(), {
    warn: () => {},
    error: () => {}
  })
  const chat = { sessionId: 'chat', itemId: 'message' }
  target.read = async () => ledTo ?? undefined
  await service.captureTurnBaseline({ ...chat, cwd: letter, wslDistro: null })
  await writeFile(path.join(sibling, 'file.txt'), 'other work\n')
  await writeFile(path.join(sibling, 'new.txt'), 'other work\n')
  const isWorkspaceBusy = async () => false
  return {
    own,
    letter,
    remap: async () => {
      await rm(letter)
      await symlink(sibling, letter, 'junction')
    },
    check: () => service.checkRewindCheckpoint({ ...chat, isWorkspaceBusy }),
    preflight: () => service.preflightRestoreForRewind({ ...chat, isWorkspaceBusy }),
    restore: () => service.restoreForRewind({ ...chat, operationId: 'rewind', isWorkspaceBusy }),
    removeSiblingNewFile: () => rm(path.join(sibling, 'new.txt')),
    siblingFiles: () =>
      Promise.all(['file.txt', 'new.txt'].map((name) => readFile(path.join(sibling, name), 'utf8')))
  }
}

/** The same without a drive letter that could move. */
const checkpointThroughLink = () => checkpointThroughLetter(null)

/** Tracked files are back, so the answer given then is the last before the search for new files. */
function moveLetterOnceRestored(chat: { remap: () => Promise<void> }, ownFile: string): void {
  let led = '//wsl/ubuntu/home/dev'
  target.read = async () => {
    const answer = led
    if (answer.includes('ubuntu') && (await readFile(ownFile, 'utf8')) === 'before\n') {
      led = '//wsl/debian/home/dev'
      await chat.remap()
    }
    return answer
  }
}

it('leaves a sibling worktree alone once the drive letter leads to it, however late it changes', async () => {
  const chat = await checkpointThroughLetter()
  await expect(chat.check()).resolves.toEqual({ canRestoreFiles: true })
  await chat.remap()
  target.read = async () => '//wsl/debian/home/dev'
  await expect(chat.check()).resolves.toEqual({ canRestoreFiles: false, reason: 'folder-changed' })
  await expect(chat.restore()).resolves.toEqual({ ok: false, reason: 'folder-changed' })
  // Changed after the restore began: only its check right before writing sees it.
  const late = await checkpointThroughLetter()
  target.read = vi
    .fn(async () => '//wsl/debian/home/dev')
    .mockResolvedValueOnce('//wsl/ubuntu/home/dev')
    .mockImplementationOnce(async () => {
      await late.remap()
      return '//wsl/debian/home/dev'
    })
  await expect(late.restore()).resolves.toEqual({ ok: false, reason: 'file-restore-failed' })
  for (const { siblingFiles } of [chat, late]) {
    await expect(siblingFiles()).resolves.toEqual(['other work\n', 'other work\n'])
  }
})

it('leaves a sibling worktree alone once a link in the path leads to it', async () => {
  const chat = await checkpointThroughLink()
  await writeFile(path.join(chat.own, 'new.txt'), 'agent\n')
  await expect(chat.restore()).resolves.toEqual({ ok: true })
  await expect(readFile(path.join(chat.own, 'new.txt'))).rejects.toThrow('ENOENT')
  await chat.remap()
  await expect(chat.preflight()).resolves.toBe('folder-changed')
  await expect(chat.restore()).resolves.toEqual({ ok: false, reason: 'folder-changed' })
  await expect(chat.siblingFiles()).resolves.toEqual(['other work\n', 'other work\n'])
})

it('refuses a confirmed rewind with the reason about the drive, not as an unavailable snapshot', async () => {
  const chat = await checkpointThroughLetter()
  target.read = async () => '//wsl/debian/home/dev'
  await expect(chat.preflight()).resolves.toBe('folder-changed')
  target.read = async () => null
  await expect(chat.preflight()).resolves.toBe('folder-unverified')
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
  await expect(readFile(path.join(backupDir!, 'files.txt'), 'utf8')).resolves.toBe(
    `blob-1: ${path.join(chat.own, 'file.txt')}\n`
  )
})

it("keeps a sibling worktree's new file when the letter moves there during the clean-up", async () => {
  const chat = await checkpointThroughLetter()
  const ownFile = path.join(chat.own, 'file.txt')
  await writeFile(ownFile, 'edited\n')
  moveLetterOnceRestored(chat, ownFile)
  const restored = await chat.restore()
  await expect(chat.siblingFiles()).resolves.toEqual(['other work\n', 'other work\n'])
  const backupDir = restored.ok ? undefined : restored.partlyRestored?.backupDir
  await expect(readFile(path.join(backupDir!, 'blob-1'), 'utf8')).resolves.toBe('edited\n')
})

it('reports no success when the last search for new files ran in another folder', async () => {
  const chat = await checkpointThroughLetter()
  await chat.removeSiblingNewFile()
  const ownFile = path.join(chat.own, 'file.txt')
  await writeFile(ownFile, 'edited\n')
  await writeFile(path.join(chat.own, 'added.txt'), 'added\n')
  moveLetterOnceRestored(chat, ownFile)
  const restored = await chat.restore()
  const backupDir = restored.ok ? undefined : restored.partlyRestored?.backupDir
  await expect(readFile(path.join(backupDir!, 'blob-1'), 'utf8')).resolves.toBe('edited\n')
})

it('stops putting files back once the folder may be another one', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-letter-rollback-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  await writeFile(path.join(root, 'first.txt'), 'first\n')
  await writeFile(path.join(root, 'last.txt'), 'last\n')
  const backup = await RawWorkspaceBackup.create(root, 'rollback')
  await backup.moveOutPath(root, 'first.txt')
  await backup.moveOutPath(root, 'last.txt')
  const assertFolderHolds = vi
    .fn(async (): Promise<void> => {
      throw new Error('moved')
    })
    .mockResolvedValueOnce(undefined)
  await expect(backup.rollback(assertFolderHolds)).resolves.toMatchObject({ failed: 1 })
  await expect(readFile(path.join(root, 'last.txt'), 'utf8')).resolves.toBe('last\n')
  await expect(readFile(path.join(root, 'first.txt'), 'utf8')).rejects.toThrow('ENOENT')
})

it('asks again when Windows gives no answer midway, instead of leaving files half restored', async () => {
  const chat = await checkpointThroughLetter()
  await writeFile(path.join(chat.own, 'file.txt'), 'edited\n')
  target.read = vi
    .fn(async (): Promise<string | null> => '//wsl/ubuntu/home/dev')
    .mockResolvedValueOnce('//wsl/ubuntu/home/dev')
    .mockResolvedValueOnce('//wsl/ubuntu/home/dev')
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null)
  await expect(chat.restore()).resolves.toEqual({ ok: true })
  await expect(readFile(path.join(chat.own, 'file.txt'), 'utf8')).resolves.toBe('before\n')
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
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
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
