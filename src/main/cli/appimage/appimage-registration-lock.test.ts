import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readManagedHookProcessIdentity } from '../../agent-hooks/installation/locking/managed-hook-owner-identity'
import { withAppImageRegistrationLock } from './appimage-registration-lock'
import { describeLockOwner, releaseLockOfEndedOwner } from './appimage-registration-lock-owner'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return { ...actual, readdir: vi.fn(actual.readdir), unlink: vi.fn(actual.unlink) }
})

// Taking a live owner's lock lets a second app prune or replace the copy being unpacked.
describe.skipIf(process.platform !== 'linux')('withAppImageRegistrationLock', () => {
  let root: string
  let lockPath: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-appimage-lock-'))
    lockPath = join(root, '.cli-registration.lock')
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  const leaveLock = async (owner: string | null): Promise<void> => {
    await mkdir(lockPath)
    if (owner) {
      await writeFile(join(lockPath, `owner ${owner}`), '')
    }
  }
  const isFreed = async (): Promise<boolean> => {
    await releaseLockOfEndedOwner(lockPath, await describeLockOwner())
    return !existsSync(lockPath)
  }
  const ownerWith = async (pid: number, change = (rest: string) => rest): Promise<string> => {
    const [, rest] = (await describeLockOwner())!.split(' ')
    return `${pid} ${change(rest)}`
  }
  const endedPid = async (): Promise<number> => {
    const child = spawn('true')
    await once(child, 'exit')
    return child.pid!
  }

  it('frees the lock of an owner that ended, or whose number another process has now', async () => {
    await leaveLock(await ownerWith(await endedPid()))
    expect(await isFreed()).toBe(true)
    await leaveLock(await ownerWith(process.pid, (rest) => rest.replace(/\d+$/, '1')))
    expect(await isFreed()).toBe(true)
  })

  it('frees the lock of an owner that ends while another waits for it', async () => {
    const owner = spawn('cat')
    const identity = await readManagedHookProcessIdentity(owner.pid!)
    await leaveLock(`${owner.pid} ${identity}`)
    const before = vi.mocked(fsPromises.readdir).mock.calls.length
    const looks = (): number => vi.mocked(fsPromises.readdir).mock.calls.length - before
    const entered = withAppImageRegistrationLock(root, async () => owner.signalCode)
    // A second look means that the first one, at a running owner, is over.
    await vi.waitFor(() => expect(looks()).toBe(2), 5_000)
    expect(existsSync(lockPath)).toBe(true)
    owner.kill()
    expect(await entered).toBe('SIGTERM')
  })

  it('keeps the lock of a running owner, an unknown owner, and one from another boot', async () => {
    const pid = await endedPid()
    const otherBoot = (rest: string): string =>
      rest.replace(/[\da-f-]{36}/, '00000000-0000-4000-8000-000000000000')
    for (const owner of [
      await describeLockOwner(),
      null,
      'not an owner',
      await ownerWith(pid, otherBoot)
    ]) {
      await leaveLock(owner)
      expect(await isFreed()).toBe(false)
      await rm(lockPath, { recursive: true })
    }
  })

  it('lets one at a time in when several find the same ended owner', async () => {
    await leaveLock(await ownerWith(await endedPid()))
    let inside = 0
    let most = 0
    await Promise.all(
      Array.from({ length: 8 }, () =>
        withAppImageRegistrationLock(root, async () => {
          most = Math.max(most, ++inside)
          expect(await readdir(lockPath)).toEqual([`owner ${await describeLockOwner()}`])
          inside--
        })
      )
    )
    expect(most).toBe(1)
  })

  it("keeps a successor's lock when a stalled process only now frees the ended owner's", async () => {
    await leaveLock(await ownerWith(await endedPid()))
    const unlink = vi.mocked(fsPromises.unlink).getMockImplementation()!
    const stalled = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    vi.mocked(fsPromises.unlink).mockImplementationOnce(async (path) => {
      stalled.resolve()
      await resume.promise
      await unlink(path)
    })
    const late = releaseLockOfEndedOwner(lockPath, await describeLockOwner())
    await stalled.promise
    await withAppImageRegistrationLock(root, async () => {
      resume.resolve()
      await late
      expect(await readdir(lockPath)).toEqual([`owner ${await describeLockOwner()}`])
    })
  })
})
