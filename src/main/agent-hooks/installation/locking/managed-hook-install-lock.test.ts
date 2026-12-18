import { randomUUID } from 'node:crypto'
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  type unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as NodeTimersPromises from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as identity from './managed-hook-owner-identity'
import {
  claimedOwnerFileName,
  claimRecordFileName,
  ownerFileName
} from './managed-hook-lock-records'
import { withManagedHookInstallLock } from './managed-hook-install-lock'

const tempHomes: string[] = []
const fsFailure = vi.hoisted(
  (): {
    canonicalUnlinkPath: string | null
    afterClaimRename: (() => Promise<void>) | null
    onRetryWait: (() => void) | null
  } => ({ canonicalUnlinkPath: null, afterClaimRename: null, onRetryWait: null })
)

vi.mock('node:timers/promises', async (importOriginal) => {
  const original = await importOriginal<typeof NodeTimersPromises>()
  return {
    ...original,
    setTimeout: async (...args: Parameters<typeof original.setTimeout>) => {
      fsFailure.onRetryWait?.()
      return await original.setTimeout(...args)
    }
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<{ rename: typeof rename; unlink: typeof unlink }>()
  return {
    ...original,
    rename: async (...args: Parameters<typeof original.rename>) => {
      await original.rename(...args)
      if (fsFailure.afterClaimRename && String(args[1]).includes('managed-hook-install.claimed-')) {
        const observe = fsFailure.afterClaimRename
        fsFailure.afterClaimRename = null
        await observe()
      }
    },
    unlink: async (path: Parameters<typeof original.unlink>[0]) => {
      if (String(path) === fsFailure.canonicalUnlinkPath) {
        fsFailure.canonicalUnlinkPath = null
        throw Object.assign(new Error('injected unlink failure'), { code: 'EACCES' })
      }
      await original.unlink(path)
    }
  }
})

async function createTempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'orca-managed-hook-lock-'))
  tempHomes.push(home)
  return home
}

afterEach(async () => {
  fsFailure.canonicalUnlinkPath = null
  fsFailure.afterClaimRename = null
  fsFailure.onRetryWait = null
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await Promise.all(tempHomes.splice(0).map((home) => rm(home, { recursive: true, force: true })))
})

it('does not mistake different macOS boot visibility for PID reuse', () => {
  const { managedHookProcessChanged } = identity
  const old = 'darwin:unknown-boot:Fri Dec 18 10:00:00 2026 Orca'
  const known = 'darwin:boot-a:Fri Dec 18 10:00:00 2026 Orca'
  expect(managedHookProcessChanged(old, known)).toBe(false)
  expect(managedHookProcessChanged(known, `${old} helper`)).toBe(false)
  expect(managedHookProcessChanged(old, known.replace('10:00', '11:00'))).toBe(true)
  expect(managedHookProcessChanged(known, known.replace('boot-a', 'boot-b'))).toBe(true)
  expect(managedHookProcessChanged(old, null)).toBe(true)
})

it('requires a known common Linux PID namespace before interpreting local PID evidence', () => {
  const { sameLinuxPidNamespace } = identity
  const local = 'linux:pid:[100]:boot:200'
  const unknown = 'linux:unknown-namespace:boot:100'
  expect(sameLinuxPidNamespace('linux:pid:[100]:boot:100', local)).toBe(true)
  expect(sameLinuxPidNamespace('linux:pid:[101]:boot:100', local)).toBe(false)
  expect(sameLinuxPidNamespace(unknown, local)).toBe(false)
  expect(sameLinuxPidNamespace(local, unknown)).toBe(false)
  expect(sameLinuxPidNamespace(unknown, unknown)).toBe(false)
})

describe('Linux lock recovery across PID namespaces', () => {
  const platform = process.platform
  const local = 'linux:pid:[101]:boot:222'
  const foreign = 'linux:pid:[202]:boot:111'
  const unknown = 'linux:unknown-namespace:boot:222'
  const host = 'shared-host'
  const missing = 2147483647
  const processRecord = (processIdentity: string, pid = process.pid) => ({
    hostIdentity: host,
    pid,
    processIdentity
  })
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    vi.spyOn(identity, 'readManagedHookProcessIdentity').mockImplementation(async (pid) =>
      pid === process.pid ? local : null
    )
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform })
  })

  async function fixture() {
    const home = await createTempHome()
    const dir = join(home, '.orca')
    await mkdir(dir)
    const lock = join(dir, 'managed-hook-install.lock')
    const token = randomUUID()
    const claimToken = randomUUID()
    const owner = join(dir, ownerFileName(token))
    const claim = join(dir, claimRecordFileName(token, claimToken))
    const witness = join(dir, claimedOwnerFileName(token, claimToken))
    const acquire = (waitTimeoutMs = 0) =>
      withManagedHookInstallLock(home, undefined, async () => 'acquired', host, { waitTimeoutMs })
    return { home, dir, lock, token, claimToken, owner, claim, witness, acquire }
  }

  it.each([foreign, unknown])(
    'preserves an unverified default owner and prior claim (%s)',
    async (scope) => {
      const { lock, owner, token, claimToken, claim, witness, acquire } = await fixture()
      const original = JSON.stringify({ token, ...processRecord(scope, missing) })
      await writeFile(owner, original)
      await link(owner, lock)
      await expect(acquire()).rejects.toThrow('Timed out waiting')
      expect(await readFile(lock, 'utf8')).toBe(original)

      const abandoned = JSON.stringify({ token, ...processRecord(local, missing) })
      const prior = JSON.stringify({ ownerToken: token, claimToken, ...processRecord(scope) })
      await writeFile(owner, abandoned)
      await writeFile(claim, prior)
      await rename(owner, witness)
      await expect(acquire(1000)).rejects.toThrow('unverifiable recovery claim')
      expect(await readFile(lock, 'utf8')).toBe(abandoned)
      expect(await readFile(witness, 'utf8')).toBe(abandoned)
      expect(await readFile(claim, 'utf8')).toBe(prior)

      await writeFile(
        claim,
        JSON.stringify({ ownerToken: token, claimToken, ...processRecord(local, missing) })
      )
      await expect(acquire(1000)).resolves.toBe('acquired')
    }
  )

  it('retains foreign publications before linking or claiming and cleans verified dead peers', async () => {
    const { dir, token, claimToken, owner, claim, witness, acquire } = await fixture()
    const publish = async (scope: string) => {
      await writeFile(owner, JSON.stringify({ token, ...processRecord(scope, missing) }))
      await writeFile(
        claim,
        JSON.stringify({ ownerToken: token, claimToken, ...processRecord(scope, missing) })
      )
    }
    await publish(foreign)
    await acquire()
    expect(await readdir(dir)).toHaveLength(2)
    await rename(owner, witness)
    await acquire()
    expect(await readFile(witness, 'utf8')).toContain(foreign)
    await publish(local)
    await writeFile(witness, JSON.stringify({ token, ...processRecord(local, missing) }))
    await acquire()
    expect(await readdir(dir)).toEqual([])
  })

  it('keeps a live recovery claim exclusive as soon as the rename is observable', async () => {
    const { owner, lock, token, acquire } = await fixture()
    const original = JSON.stringify({ token, ...processRecord(local, missing) })
    await writeFile(owner, original)
    await link(owner, lock)
    fsFailure.afterClaimRename = async () => {
      await expect(acquire()).rejects.toThrow('Timed out waiting')
      expect(await readFile(lock, 'utf8')).toBe(original)
    }
    await expect(acquire(1000)).resolves.toBe('acquired')
    expect(fsFailure.afterClaimRename).toBeNull()
  })

  it('recovers only our own inactive owner and claim when /proc hides namespaces', async () => {
    vi.mocked(identity.readManagedHookProcessIdentity).mockResolvedValue(unknown)
    const { home, lock, token, owner } = await fixture()
    const use = (waitTimeoutMs: number) =>
      withManagedHookInstallLock(home, undefined, async () => 'acquired', host, {
        canReclaim: async () => false,
        waitTimeoutMs
      })
    fsFailure.canonicalUnlinkPath = lock
    await use(1000)
    expect(await readFile(lock, 'utf8')).toContain(unknown)
    await expect(use(1000)).resolves.toBe('acquired')
    const collision = JSON.stringify({ token, ...processRecord(unknown) })
    await writeFile(owner, collision)
    await link(owner, lock)
    await expect(use(0)).rejects.toThrow('Timed out waiting')
    expect(await readFile(lock, 'utf8')).toBe(collision)
  })
})

describe.skipIf(process.platform === 'win32')('withManagedHookInstallLock', () => {
  it('recovers its inactive token after a failed unlink even when live PIDs are protected', async () => {
    const home = await createTempHome()
    const lock = join(home, '.orca', 'managed-hook-install.lock')
    const options = { canReclaim: async () => false, waitTimeoutMs: 1000 }
    fsFailure.canonicalUnlinkPath = lock
    await withManagedHookInstallLock(home, undefined, async () => {}, undefined, options)
    const abandoned = await readFile(lock, 'utf8')
    const next = await withManagedHookInstallLock(
      home,
      undefined,
      () => readFile(lock, 'utf8'),
      undefined,
      options
    )
    expect(next).not.toBe(abandoned)
    await expect(readFile(lock)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('serializes installers across relay runtime instances', async () => {
    const home = await createTempHome()
    let releaseFirst!: () => void
    let markFirstStarted!: () => void
    const firstStarted = new Promise<void>((resolve) => (markFirstStarted = resolve))
    const secondRun = vi.fn(async () => 'second')
    const first = withManagedHookInstallLock(home, undefined, () => {
      markFirstStarted()
      return new Promise<string>((resolve) => (releaseFirst = () => resolve('first')))
    })
    await firstStarted
    const retryStarted = new Promise<void>((resolve) => {
      fsFailure.onRetryWait = resolve
    })
    const second = withManagedHookInstallLock(home, undefined, secondRun)
    try {
      await retryStarted
      expect(secondRun).not.toHaveBeenCalled()
    } finally {
      releaseFirst()
      await Promise.allSettled([first, second])
    }
    await expect(first).resolves.toBe('first')
    await expect(second).resolves.toBe('second')
  })

  it('does not let a late release delete a replacement owner lock', async () => {
    const home = await createTempHome()
    const lockPath = join(home, '.orca', 'managed-hook-install.lock')
    let releaseFirst!: () => void
    let markFirstStarted!: () => void
    const firstStarted = new Promise<void>((resolve) => (markFirstStarted = resolve))
    const first = withManagedHookInstallLock(home, undefined, () => {
      markFirstStarted()
      return new Promise<void>((resolve) => (releaseFirst = resolve))
    })
    await firstStarted
    await rename(lockPath, `${lockPath}.displaced`)

    let releaseSecond!: () => void
    let markSecondStarted!: () => void
    const secondStarted = new Promise<void>((resolve) => (markSecondStarted = resolve))
    const second = withManagedHookInstallLock(home, undefined, () => {
      markSecondStarted()
      return new Promise<void>((resolve) => (releaseSecond = resolve))
    })
    await secondStarted

    releaseFirst()
    await first
    const thirdRun = vi.fn()
    const controller = new AbortController()
    const retryStarted = new Promise<void>((resolve) => {
      fsFailure.onRetryWait = resolve
    })
    const third = withManagedHookInstallLock(home, controller.signal, thirdRun)
    try {
      await retryStarted
      expect(thirdRun).not.toHaveBeenCalled()
      controller.abort()
      await expect(third).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      controller.abort()
      releaseSecond()
      await Promise.allSettled([second, third])
    }
    await second
  })
})
