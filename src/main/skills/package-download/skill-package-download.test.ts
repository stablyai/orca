import { createHash } from 'node:crypto'
import { chmod, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SKILL_PACKAGE_CONTENT_TYPE } from '#shared/skills/packages/skill-package-manifest'
import { setMainHttpClient } from '../../network/http-client'
import { downloadSkillPackageGrant } from './skill-package-download'

const roots: string[] = []
const bytes = Buffer.from('private skill package')
const digest = createHash('sha256').update(bytes).digest('hex')

afterEach(async () => {
  setMainHttpClient(null)
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-skill-download-test-'))
  roots.push(root)
  return root
}

async function remainingDownloadFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map(async (entry) =>
      entry.isDirectory()
        ? (await readdir(join(root, entry.name))).map((name) => join(entry.name, name))
        : [entry.name]
    )
  )
  return nested.flat()
}

function response(body: BodyInit | null, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  if (body && !headers.has('content-type')) {
    headers.set('content-type', SKILL_PACKAGE_CONTENT_TYPE)
  }
  return new Response(body, { ...init, headers })
}

function fetcher(implementation: (url: string) => Promise<Response>): typeof fetch {
  return vi.fn(async (input) => implementation(String(input))) as typeof fetch
}

async function input(overrides: Record<string, unknown> = {}) {
  return {
    url: 'https://storage.test/package.tar.gz?signature=private',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    expectedArchiveSha256: digest,
    expectedCompressedBytes: bytes.length,
    temporaryRoot: await temporaryRoot(),
    allowedOrigins: ['https://storage.test'],
    requireHttps: true,
    fetcher: fetcher(async () => response(bytes)),
    ...overrides
  }
}

describe('downloadSkillPackageGrant', () => {
  it('streams a verified package into an owner-private temporary file', async () => {
    const downloadInput = await input()
    if (process.platform !== 'win32') {
      await chmod(downloadInput.temporaryRoot, 0o755)
    }
    const result = await downloadSkillPackageGrant(downloadInput)
    expect(await readFile(result.archivePath)).toEqual(bytes)
    expect(result.archiveSha256).toBe(digest)
    expect(result.compressedBytes).toBe(bytes.length)
    if (process.platform !== 'win32') {
      expect((await stat(downloadInput.temporaryRoot)).mode & 0o777).toBe(0o700)
      expect((await stat(dirname(result.archivePath))).mode & 0o777).toBe(0o700)
      expect((await stat(result.archivePath)).mode & 0o777).toBe(0o600)
    }
    await result.cleanup()
    await expect(readFile(result.archivePath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects untrusted origins and insecure grant URLs before fetch', async () => {
    const untrusted = await input({ url: 'https://attacker.test/package.tar.gz' })
    await expect(downloadSkillPackageGrant(untrusted)).rejects.toThrow(
      'skill-download-origin-rejected'
    )
    expect(untrusted.fetcher).not.toHaveBeenCalled()

    const insecure = await input({
      url: 'http://storage.test/package.tar.gz',
      allowedOrigins: ['http://storage.test']
    })
    await expect(downloadSkillPackageGrant(insecure)).rejects.toThrow('skill-download-url-rejected')
  })

  it('rejects protocol-relative host-confusion redirects', async () => {
    const confused = await input({
      fetcher: fetcher(async () =>
        response(null, { status: 307, headers: { location: '//storage.test.attacker.test/file' } })
      )
    })

    await expect(downloadSkillPackageGrant(confused)).rejects.toThrow(
      'skill-download-origin-rejected'
    )
  })

  it('deletes partial bytes after size and digest failures', async () => {
    const sizeInput = await input({
      expectedCompressedBytes: bytes.length - 1,
      fetcher: fetcher(async () => response(bytes))
    })
    await expect(downloadSkillPackageGrant(sizeInput)).rejects.toThrow('skill-download-size-limit')
    expect(await remainingDownloadFiles(sizeInput.temporaryRoot)).toEqual([])

    const digestInput = await input({ expectedArchiveSha256: '0'.repeat(64) })
    await expect(downloadSkillPackageGrant(digestInput)).rejects.toThrow(
      'skill-download-archive-digest-mismatch'
    )
    expect(await remainingDownloadFiles(digestInput.temporaryRoot)).toEqual([])
  })

  it('physically aborts a fetch stalled past grant expiry', async () => {
    vi.useFakeTimers()
    const stalled = await input({
      expiresAt: new Date(Date.now() + 100).toISOString(),
      fetcher: vi.fn(
        async (_input: URL | RequestInfo, init?: RequestInit) =>
          await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true
            })
          })
      ) as typeof fetch
    })

    const download = downloadSkillPackageGrant(stalled)
    const expectation = expect(download).rejects.toThrow('skill-download-grant-expired')
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(100)
    await expectation
    vi.useRealTimers()
  })

  it('accepts mixed-case and whitespace-padded skill package content types', async () => {
    const downloadInput = await input({
      fetcher: fetcher(async () =>
        response(bytes, {
          headers: { 'content-type': 'Application/Vnd.Orca.Skill+Tar+Gzip ; charset=binary' }
        })
      )
    })
    const result = await downloadSkillPackageGrant(downloadInput)
    expect(result.archiveSha256).toBe(digest)
    await result.cleanup()

    const wrongType = await input({
      fetcher: fetcher(async () =>
        response(bytes, { headers: { 'content-type': 'application/octet-stream' } })
      )
    })
    await expect(downloadSkillPackageGrant(wrongType)).rejects.toThrow(
      'skill-download-content-type-invalid'
    )
  })
})
