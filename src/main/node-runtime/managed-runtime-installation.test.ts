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
import { installFailureKind } from './managed-runtime-release-install'
import { GROK_MANAGED_CLI } from '../grok/grok-managed-runtime'
import { setMainHttpClient } from '../network/http-client'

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
  setMainHttpClient(null)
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
    watchUpdatesEnabled: options.watchUpdatesEnabled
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

  it('still publishes and runs the next install when the result callback throws', async () => {
    await seedRelease(OLD)
    const kinds: string[] = []
    const report: Parameters<ManagedRuntimeInstallation['updateIfBehind']>[0] = (run) => {
      kinds.push(run.committed ? 'updated' : installFailureKind(run.failure))
      throw new Error('reporting broke')
    }
    // A cut-off body fails its checksum too, but only a whole archive proves a mismatch.
    const cutOff = installation(serve(PINNED.bytes.subarray(1)))
    await cutOff.updateIfBehind(report)
    expect((await settled(cutOff)).operation?.phase).toBe('failed')
    await rm(recordFile(), { force: true })

    const fetcher = serve(republished())
    const subject = installation(fetcher)
    await subject.updateIfBehind(report)
    expect((await settled(subject)).operation?.phase).toBe('failed')
    await vi.waitFor(() => expect(kinds).toEqual(['download_failed', 'checksum']))
    fetcher.mockImplementation(async () => new Response(new Uint8Array(PINNED.bytes)))
    subject.install()
    expect((await settled(subject)).operation?.phase).toBe('succeeded')
    expect(kinds).toHaveLength(2)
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
})

it('names a network failure or the space a full disk needs, so clients can translate it', async () => {
  const failure = async (subject: ManagedRuntimeInstallation) => {
    subject.install()
    return (await settled(subject)).operation?.failure
  }
  expect(await failure(installation(refuse()))).toEqual({ code: 'network' })
  const proxyPage = serve(Buffer.from('<html>sign in</html>'))
  expect(await failure(installation(proxyPage))).toEqual({ code: 'network' })
  const offline = runtime({ refreshPin: () => Promise.reject(new Error('fetch failed')) })
  expect(await failure(installation(serve(), { runtime: offline }))).toEqual({ code: 'network' })
  const huge = { ...PINNED.pin, archiveBytes: 2 ** 60 }
  expect(await failure(installation(serve(), { runtime: runtime({ pin: () => huge }) }))).toEqual({
    code: 'disk',
    neededBytes: expect.any(Number)
  })
  const html = runtime({ refreshPin: async () => void JSON.parse('<html>') })
  expect(await failure(installation(serve(), { runtime: html }))).toEqual({ code: 'network' })
  const noBuild = runtime({ refreshPin: () => Promise.reject(new Error('no matching build')) })
  expect(await failure(installation(serve(), { runtime: noBuild }))).toBeUndefined()
  const wrong = serve(Buffer.alloc(PINNED.bytes.length))
  expect(await failure(installation(wrong))).toBeUndefined()
})

// Grok 2.x has its own sign-in, so an unasked move would sign a 1.x user out.
it("never moves Orca's 1.x Grok to 2.x by an update or a repair", async () => {
  const unifiedLookups: string[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (url, init) => {
      if (!url.startsWith('https://registry.npmjs.org/')) {
        unifiedLookups.push(url)
        return new Response('unavailable', { status: 503 })
      }
      return init?.method === 'HEAD'
        ? new Response(null, { headers: { 'content-length': '1' } })
        : Response.json({
            version: '1.0.122',
            dist: {
              tarball: 'https://registry.npmjs.org/grok.tgz',
              integrity: `sha512-${createHash('sha512').digest('base64')}`
            }
          })
    }
  })
  const { runtime: grok, executable } = GROK_MANAGED_CLI
  const release = join(grok.root(data), '1.0.100')
  const command = executable(release)
  await mkdir(join(release, 'bin'), { recursive: true })
  await writeFile(command, 'grok')
  await chmod(command, 0o755)
  await writeRuntimeReleaseReceipt(release, {
    version: '1.0.100',
    url: 'https://registry.npmjs.org/old.tgz',
    archiveSha256: sha256('old'),
    archiveBytes: 1,
    format: 'tar.gz',
    executables: [command.slice(release.length + 1).replaceAll('\\', '/')]
  })
  const requested: string[] = []
  const subject = installation(
    async (url) => {
      requested.push(url)
      return new Response('denied', { status: 403 })
    },
    { runtime: grok }
  )
  await subject.updateIfBehind()
  expect(await settled(subject)).toMatchObject({ installedVersion: '1.0.100', version: '1.0.122' })
  await writeFile(join(grok.root(data), '2027-backup'), '')
  await rm(command)
  subject.install()
  expect(await settled(subject)).toMatchObject({ installedVersion: null, version: '1.0.122' })
  expect(requested).toEqual([
    'https://registry.npmjs.org/grok.tgz',
    'https://registry.npmjs.org/grok.tgz'
  ])
  expect(unifiedLookups).toEqual([])

  subject.remove()
  await vi.waitFor(async () =>
    expect((await subject.status()).operation).toMatchObject({ kind: 'remove', phase: 'succeeded' })
  )
  await expect(grok.refreshPin?.()).rejects.toThrow()
  expect(unifiedLookups).not.toEqual([])
})
