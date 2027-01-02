import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readManagedHookProcessIdentity } from '../../agent-hooks/installation/locking/managed-hook-owner-identity'
import { withAppImageRegistrationLock } from './appimage-registration-lock'
import { describeLockOwner, releaseLockOfEndedOwner } from './appimage-registration-lock-owner'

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
      await writeFile(join(lockPath, 'owner'), owner)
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
    const entered = withAppImageRegistrationLock(root, async () => owner.signalCode)
    await releaseLockOfEndedOwner(lockPath, await describeLockOwner())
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
          expect(await readFile(join(lockPath, 'owner'), 'utf8')).toBe(await describeLockOwner())
          inside--
        })
      )
    )
    expect(most).toBe(1)
  })
})
