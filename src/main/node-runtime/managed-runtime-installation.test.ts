import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ManagedRuntimeInstallation,
  type ManagedRuntimeInstallationDeps
} from './managed-runtime-installation'
import {
  resolveInstalledRuntimeRelease,
  runtimeReleaseId,
  writeRuntimeReleaseReceipt,
  type ManagedRuntime,
  type ManagedRuntimePin
} from './managed-runtime-release'

const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')

function serverPin(version: string): { pin: ManagedRuntimePin; bytes: Buffer } {
  const bytes = Buffer.from(`#!/bin/sh\n# server ${version}\n`)
  return {
    bytes,
    pin: {
      version,
      url: `https://downloads.invalid/server-${version}`,
      archiveSha256: sha256(bytes),
      archiveBytes: bytes.length,
      format: 'file',
      members: [{ path: 'server', sha256: sha256(bytes), bytes: bytes.length }]
    }
  }
}

const PINNED = serverPin('1.5.2')
const OLD = serverPin('1.5.0')

let data: string
let root: string

beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'orca-runtime-autoupdate-'))
  root = join(data, 'agent-runtimes', 'server')
  await seedRestartedBaseline()
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(data, { recursive: true, force: true })
})

// Recording began in an earlier boot, so no older Orca's processes remain.
async function seedRestartedBaseline() {
  await mkdir(join(data, 'agent-runtimes'), { recursive: true })
  await writeFile(
    join(data, 'agent-runtimes', '.release-users-baseline.json'),
    JSON.stringify({ boot: { id: 'earlier-boot', startedAt: 0, uptimeMs: 0 }, releases: [] })
  )
}

/** An Orca-published release, as an earlier build's Install left it. */
async function seedRelease({ pin, bytes }: { pin: ManagedRuntimePin; bytes: Buffer }) {
  const folder = join(root, pin.version)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'server'), bytes)
  await chmod(join(folder, 'server'), 0o755)
  await writeRuntimeReleaseReceipt(folder, pin)
}

function runtime(overrides: Partial<ManagedRuntime> = {}): ManagedRuntime {
  return {
    label: 'Server',
    root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'server'),
    pin: () => PINNED.pin,
    updatesToPin: true,
    ...overrides
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

function serve(bytes: Buffer = PINNED.bytes) {
  return vi.fn<Fetch>(async () => new Response(new Uint8Array(bytes)))
}

/** A download refused in a way that may pass (not a checksum mismatch), without network retries. */
function refuse() {
  return vi.fn<Fetch>(async () => new Response('denied', { status: 403 }))
}

function installation(
  fetcher: Fetch,
  options: {
    runtime?: ManagedRuntime
    updatesEnabled?: () => boolean
    watchUpdatesEnabled?: ManagedRuntimeInstallationDeps['watchUpdatesEnabled']
    onAutoUpdateResult?: ManagedRuntimeInstallationDeps['onAutoUpdateResult']
    external?: boolean
  } = {}
) {
  return new ManagedRuntimeInstallation('server-agent', options.runtime ?? runtime(), {
    dataDirectory: data,
    program: 'server',
    findExternal: async () => options.external === true,
    fence: (work) => work(),
    fetcher,
    updatesEnabled: options.updatesEnabled,
    watchUpdatesEnabled: options.watchUpdatesEnabled,
    onAutoUpdateResult: options.onAutoUpdateResult
  })
}

async function settled(subject: ManagedRuntimeInstallation) {
  await vi.waitFor(async () => {
    const phase = (await subject.status(false)).operation?.phase
    expect(['succeeded', 'failed', 'cancelled']).toContain(phase)
  })
  return subject.status(false)
}

const launches = () => resolveInstalledRuntimeRelease(root, PINNED.pin).release

const recordFile = () => join(data, 'agent-runtimes', '.server-auto-update.json')

async function writeRecord(fields: { attempts: number; lastAt: number }) {
  await mkdir(join(data, 'agent-runtimes'), { recursive: true })
  await writeFile(
    recordFile(),
    JSON.stringify({ releaseId: runtimeReleaseId(PINNED.pin), declined: false, ...fields })
  )
}

it('updates an older Orca install to the pinned release without a click', async () => {
  await seedRelease(OLD)
  const fetcher = serve()
  const subject = installation(fetcher)
  await subject.updateIfBehind()
  const state = await settled(subject)
  expect(state.operation?.phase).toBe('succeeded')
  expect(state).toMatchObject({ installedVersion: '1.5.2', installedCurrent: true })
  expect(launches()).toMatchObject({ version: '1.5.2', current: true })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('leaves sign-in files beside the releases untouched', async () => {
  await seedRelease(OLD)
  const tokens = join(data, 'agent-chat', 'agent-auth')
  await mkdir(tokens, { recursive: true })
  const files = ['oauth_token.json', 'google_accounts.json']
  for (const name of files) {
    await writeFile(join(tokens, name), `{"token":"${name}"}`)
  }
  const read = () =>
    Promise.all(
      files.map(async (name) => {
        const path = join(tokens, name)
        return { hash: sha256(await readFile(path)), mtime: (await stat(path)).mtimeMs }
      })
    )
  const before = await read()
  const subject = installation(serve())
  await subject.updateIfBehind()
  expect((await settled(subject)).operation?.phase).toBe('succeeded')
  expect(await read()).toEqual(before)
})

it('keeps the older release on failure and backs off before retrying', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await seedRelease(OLD)
  const fetcher = refuse()
  const subject = installation(fetcher)
  await subject.updateIfBehind()
  const failed = await settled(subject)
  expect(failed.operation).toMatchObject({ phase: 'failed' })
  // It names the copy still in use, so the failure doesn't read as a broken install.
  expect(failed.operation?.error).toMatch(
    /^Couldn't update to 1\.5\.2, so 1\.5\.0 is still in use\./
  )
  expect(failed.operation?.error).toMatch(/Couldn't download Server/)
  // Settings still offers Update on the copy chats keep running.
  expect(failed).toMatchObject({ installedVersion: '1.5.0', installedCurrent: false })
  expect(launches()).toMatchObject({ version: '1.5.0', current: false })
  expect(await readdir(root)).toEqual(['1.5.0'])

  await subject.updateIfBehind()
  vi.setSystemTime(Date.now() + 59 * 60_000)
  await subject.updateIfBehind()
  expect(fetcher).toHaveBeenCalledTimes(1)
  vi.setSystemTime(Date.now() + 2 * 60_000)
  await subject.updateIfBehind()
  await settled(subject)
  expect(fetcher).toHaveBeenCalledTimes(2)
  // The second failure waits two hours.
  vi.setSystemTime(Date.now() + 90 * 60_000)
  await subject.updateIfBehind()
  expect(fetcher).toHaveBeenCalledTimes(2)
  vi.setSystemTime(Date.now() + 31 * 60_000)
  await subject.updateIfBehind()
  await settled(subject)
  expect(fetcher).toHaveBeenCalledTimes(3)
  // Three automatic attempts are all; Update stays offered.
  vi.setSystemTime(Date.now() + 30 * 24 * 60 * 60_000)
  await subject.updateIfBehind()
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect((await subject.status()).updatesAutomatically).toBeUndefined()
})

it('honors the kill switch', async () => {
  await seedRelease(OLD)
  const fetcher = serve()
  await installation(fetcher, { updatesEnabled: () => false }).updateIfBehind()
  expect(fetcher).not.toHaveBeenCalled()
  expect(launches()).toMatchObject({ version: '1.5.0' })
})

it('keeps its backoff across host restarts, so a failing update is not fetched on every start', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await seedRelease(OLD)
  const fetcher = refuse()
  const first = installation(fetcher)
  await first.updateIfBehind()
  expect((await settled(first)).operation?.phase).toBe('failed')
  // orcad idle-exits and a client reconnects: each start is a new installation.
  for (let start = 0; start < 3; start += 1) {
    vi.setSystemTime(Date.now() + 10 * 60_000)
    await installation(fetcher).updateIfBehind()
  }
  expect(fetcher).toHaveBeenCalledTimes(1)
  // Once the wait has passed, a later start tries again.
  vi.setSystemTime(Date.now() + 31 * 60_000)
  const later = installation(fetcher)
  await later.updateIfBehind()
  await settled(later)
  expect(fetcher).toHaveBeenCalledTimes(2)
  // The record sits beside the release root, where launch reclaim never deletes it.
  expect(await readdir(join(data, 'agent-runtimes'))).toContain('.server-auto-update.json')
  installation(fetcher)
  await vi.waitFor(async () => expect(await readdir(root)).toEqual(['1.5.0']))
  expect(await readdir(join(data, 'agent-runtimes'))).toContain('.server-auto-update.json')
})

describe('limits on automatic attempts', () => {
  const day = 24 * 60 * 60_000

  it('downloads a release that keeps failing at most three times in thirty days of restarts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await seedRelease(OLD)
    const fetcher = refuse()
    // An orcad that restarts every hour, each start running its check.
    for (let hour = 0; hour < 30 * 24; hour += 1) {
      const host = installation(fetcher)
      await host.updateIfBehind()
      if ((await host.status(false)).operation) {
        await settled(host)
      }
      vi.setSystemTime(Date.now() + 60 * 60_000)
    }
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  /** Whether a host's check starts an install; install() sets the operation before it returns. */
  async function checkStarts(host: ManagedRuntimeInstallation): Promise<boolean> {
    await host.updateIfBehind()
    const started = (await host.status(false)).operation !== null
    if (started) {
      await settled(host)
    }
    return started
  }

  /** The same size as the pinned archive, with other bytes: the release itself differs. */
  const republished = () => Buffer.from(PINNED.bytes.toString().replace('1.5.2', '9.9.9'))

  it('gives up after one whole archive whose hash differs, which recurs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await seedRelease(OLD)
    expect(republished().length).toBe(PINNED.bytes.length)
    const fetcher = serve(republished())
    const subject = installation(fetcher)
    await subject.updateIfBehind()
    expect((await settled(subject)).operation?.error).toMatch(/didn't match/)
    vi.setSystemTime(Date.now() + 30 * day)
    expect(await checkStarts(installation(fetcher))).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('starts no automatic attempt when its record cannot be written', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await seedRelease(OLD)
    // A directory where the record goes: the rename onto it fails every time.
    await mkdir(recordFile(), { recursive: true })
    const fetcher = refuse()
    for (let start = 0; start < 6; start += 1) {
      const host = installation(fetcher)
      expect(await checkStarts(host)).toBe(false)
      expect((await host.status()).updatesAutomatically).toBeUndefined()
      vi.setSystemTime(Date.now() + 60 * 60_000)
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('sweeps temporaries an interrupted write left, and forgets the record on Remove', async () => {
    await seedRelease(OLD)
    await writeRecord({ attempts: 1, lastAt: Date.now() })
    await writeFile(`${recordFile()}.123-abc.tmp`, '{')
    const subject = installation(serve())
    await subject.status()
    expect(existsSync(`${recordFile()}.123-abc.tmp`)).toBe(false)
    subject.remove()
    expect((await settled(subject)).operation?.phase).toBe('succeeded')
    expect(existsSync(recordFile())).toBe(false)
  })

  it('reports trigger and classified result only for started automatic updates', async () => {
    await seedRelease(OLD)
    const events: [string, string][] = []
    const onAutoUpdateResult = (trigger: string, result: string) =>
      void events.push([trigger, result])

    // Manual install and already-current or external checks emit nothing.
    const external = installation(serve(), { external: true, onAutoUpdateResult })
    await external.updateIfBehind('model_needed')
    expect(events).toEqual([])

    // Download failure (HTTP 403), checksum mismatch, disk error (ENOSPC), busy (EBUSY), and cancel.
    const httpFail = installation(refuse(), { onAutoUpdateResult })
    await httpFail.updateIfBehind('ordinary')
    await settled(httpFail)
    await rm(recordFile(), { force: true })

    const checksumFail = installation(serve(republished()), { onAutoUpdateResult })
    await checksumFail.updateIfBehind('model_needed')
    await settled(checksumFail)
    await rm(recordFile(), { force: true })

    const diskFail = installation(
      async () => {
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
      },
      { onAutoUpdateResult }
    )
    await diskFail.updateIfBehind('ordinary')
    await settled(diskFail)
    await rm(recordFile(), { force: true })

    const busyFail = installation(
      async () => {
        throw Object.assign(new Error('locked'), { code: 'EBUSY' })
      },
      { onAutoUpdateResult }
    )
    await busyFail.updateIfBehind('ordinary')
    await settled(busyFail)
    await rm(recordFile(), { force: true })

    let onDisabled: (() => void) | undefined
    const cancelled = installation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
          onDisabled?.()
        }),
      {
        watchUpdatesEnabled: (cb) => {
          onDisabled = cb
          return () => {}
        },
        onAutoUpdateResult
      }
    )
    await cancelled.updateIfBehind('model_needed')
    await settled(cancelled)
    await rm(recordFile(), { force: true })

    const otherFail = installation(serve(), {
      runtime: runtime({
        validate: async () => {
          throw new Error('refused to start')
        }
      }),
      onAutoUpdateResult
    })
    await otherFail.updateIfBehind('ordinary')
    await settled(otherFail)
    await rm(recordFile(), { force: true })

    // Success under model_needed, followed by an up-to-date check and a manual install (both silent).
    const ok = installation(serve(), { onAutoUpdateResult })
    await ok.updateIfBehind('model_needed')
    await settled(ok)
    await ok.updateIfBehind('ordinary')
    ok.install()
    await settled(ok)

    expect(events).toEqual([
      ['ordinary', 'download_failed'],
      ['model_needed', 'checksum'],
      ['ordinary', 'disk'],
      ['ordinary', 'busy_or_deferred'],
      ['model_needed', 'busy_or_deferred'],
      ['ordinary', 'other'],
      ['model_needed', 'updated']
    ])
  })
})
