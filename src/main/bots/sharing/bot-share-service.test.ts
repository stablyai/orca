import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  BOT_PACKAGE_MANIFEST_PATH,
  BOT_PACKAGE_NEWER_ERROR
} from '../../../shared/bots/bot-package'
import { BOT_SHARE_ERRORS } from '../../../shared/bots/bot-share-errors'
import { SKILL_PACKAGE_CONTENT_TYPE } from '../../../shared/skills/packages/skill-package-manifest'
import {
  SKILL_CLOUD_UNCODED_ERROR,
  SkillCloudRequestError
} from '../../skills/cloud/skill-cloud-request-error'
import { writeSkillTarGzip } from '../../skills/package-archive/skill-package-tar'
import { makeTestBot } from '../bot.test-fixture'
import { useBotToolCredentialsRoot } from '../bot-tool-credentials'
import { BotShareCandidates } from './bot-package-export'
import { BOT_TRANSPORT_MANIFEST_PATH, botPackageDigest } from './bot-package-transport'
import { botShareCloudRefusal, BotShareClient } from './bot-share-client'
import { BotShareService } from './bot-share-service'
import { readBotShareable } from './bot-share-sources'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-bot-share-service-test-'))
  useBotToolCredentialsRoot(join(root, 'credentials'))
})

afterEach(async () => {
  useBotToolCredentialsRoot(null)
  await rm(root, { recursive: true, force: true })
})

// STA-16989: an older pick that finished late replaced the newer pick's preview, which then expired.
it("never lets an older build's preview replace the newer one's", async () => {
  const bot = makeTestBot({ id: '3f2b6c1e-8d4a-4b7e-9c1f-5a6d7e8f9a0b', name: 'Release notes' })
  const home = join(root, 'home')
  await mkdir(home, { recursive: true })
  await writeFile(join(home, 'SOUL.md'), '# Release notes\n')
  const shareable = await readBotShareable({ bot, home, automations: [] })
  let finishOlder: () => void = () => {}
  const olderRead = new Promise<void>((resolve) => {
    finishOlder = resolve
  })
  let reads = 0
  const candidates = new BotShareCandidates(join(root, 'candidates'))
  const service = new BotShareService({
    // Local-only builds never ask the cloud for the package id.
    client: new BotShareClient({
      auth: async () => {
        throw new Error('not signed in')
      }
    }),
    candidates,
    readShareable: async () => {
      reads += 1
      if (reads === 1) {
        await olderRead
      }
      return shareable
    }
  })
  try {
    const older = service.prepare(bot, {}, { localOnly: true })
    const newer = await service.prepare(bot, {}, { localOnly: true })

    finishOlder()

    await expect(older).rejects.toThrow(BOT_SHARE_ERRORS.prepareAgain)
    expect(candidates.get(newer.candidate.candidateId)).not.toBeNull()
  } finally {
    await candidates.dispose()
  }
})

it('maps cloud 429, 5xx and transport failures to unreachable while preserving 404, 409 and unavailable', () => {
  for (const error of [
    new SkillCloudRequestError(429, 'skill_rate_limit_exceeded', 'Too many requests'),
    new SkillCloudRequestError(503, 'skill_download_disabled', 'Downloads disabled'),
    new SkillCloudRequestError(502, SKILL_CLOUD_UNCODED_ERROR, 'The skill Cloud request failed.'),
    new Error('skill-cloud-request-timeout'),
    new TypeError('fetch failed'),
    new Error('net::ERR_PROXY_CONNECTION_FAILED')
  ]) {
    const mapped = botShareCloudRefusal(error)
    expect(mapped).toBeInstanceOf(Error)
    expect(mapped instanceof Error ? mapped.message : '').toBe(BOT_SHARE_ERRORS.unreachable)
  }

  const notFound = new SkillCloudRequestError(404, 'skill_share_not_found', 'Not found')
  expect(botShareCloudRefusal(notFound)).toBe(notFound)

  const conflict = new SkillCloudRequestError(409, 'share_version_changed', 'Moved')
  expect(botShareCloudRefusal(conflict)).toBe(conflict)

  const disabled = botShareCloudRefusal(
    new SkillCloudRequestError(503, 'skill_package_bot_sharing_disabled', 'Disabled')
  )
  expect(disabled instanceof Error ? disabled.message : '').toBe(BOT_SHARE_ERRORS.unavailable)
})

function reviewService(fetcher: typeof fetch, downloadRoot: string): BotShareService {
  const candidates = new BotShareCandidates(join(root, 'candidates'))
  return new BotShareService({
    client: new BotShareClient({
      apiUrl: 'https://share.onorca.dev',
      fetcher,
      auth: async () => {
        throw new Error('not signed in')
      }
    }),
    candidates,
    readShareable: async () => {
      throw new Error('unused')
    },
    download: {
      temporaryRoot: downloadRoot,
      allowedOrigins: ['https://storage.example'],
      requireHttps: true,
      fetcher
    }
  })
}

async function newerSchemaArchive(): Promise<{
  bytes: Buffer
  archiveSha256: string
  compressedBytes: number
  botDigest: string
}> {
  const soul = Buffer.from('# Secret Soul Text Should Never Appear In Logs\n', 'utf8')
  const manifest = Buffer.from(JSON.stringify({ schemaVersion: 2, name: 'Future Bot' }), 'utf8')
  const sha = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex')
  const files = [
    {
      path: 'SOUL.md',
      size: soul.length,
      executable: false,
      classification: 'text' as const,
      sha256: sha(soul),
      identitySha256: sha(soul),
      role: 'soul'
    },
    {
      path: BOT_PACKAGE_MANIFEST_PATH,
      size: manifest.length,
      executable: false,
      classification: 'text' as const,
      sha256: sha(manifest),
      identitySha256: sha(manifest),
      role: 'manifest'
    }
  ]
  const botDigest = botPackageDigest(files)
  const transport = Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      kind: 'bot',
      packageId: 'pkg_future_1',
      versionId: 'ver_future_1',
      name: 'bot-future',
      displayName: 'Future Bot',
      description: 'Made by a newer Orca',
      createdAt: '2026-12-01T00:00:00Z',
      files,
      botDigest
    }),
    'utf8'
  )
  const archivePath = join(root, 'future.tar.gz')
  const written = await writeSkillTarGzip(archivePath, [
    {
      path: BOT_TRANSPORT_MANIFEST_PATH,
      size: transport.length,
      executable: false,
      bytes: transport
    },
    { path: 'SOUL.md', size: soul.length, executable: false, bytes: soul },
    { path: BOT_PACKAGE_MANIFEST_PATH, size: manifest.length, executable: false, bytes: manifest }
  ])
  return {
    bytes: await readFile(archivePath),
    archiveSha256: written.archiveSha256,
    compressedBytes: written.compressedBytes,
    botDigest
  }
}

it('logs only step and sanitized status or code on review failure without URLs, tokens or contents', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const secretToken = 'secret-grant-token-98765'
  const secretUrl = `https://storage.example/bucket/pkg.tar.gz?X-Goog-Signature=${secretToken}`
  const downloadRoot = join(root, 'downloads')
  try {
    // 1. resolve failure (HTTP 503 with sensitive text in body)
    const resolveFail = reviewService(
      async () =>
        new Response(
          JSON.stringify({
            code: 'skill_download_disabled',
            message: `Blocked ${secretUrl} Bearer ${secretToken}`
          }),
          { status: 503, headers: { 'content-type': 'application/json' } }
        ),
      downloadRoot
    )
    await expect(resolveFail.review('share_fake_1')).rejects.toThrow(BOT_SHARE_ERRORS.unreachable)
    expect(warn).toHaveBeenCalledTimes(1)
    const resolveLog = String(warn.mock.calls[0]?.[0] ?? '')
    expect(resolveLog).toContain('step=resolve')
    expect(resolveLog).toContain('status=503')
    expect(resolveLog).toContain('code=skill_download_disabled')
    expect(resolveLog).not.toContain('https://')
    expect(resolveLog).not.toContain(secretToken)
    expect(resolveLog).not.toContain('share_fake_1')

    // 2. download failure (wrong content type from signed URL)
    warn.mockClear()
    const archive = await newerSchemaArchive()
    const version = {
      packageId: 'pkg_future_1',
      versionId: 'ver_future_1',
      name: 'bot-future',
      description: 'Made by a newer Orca',
      packageDigest: archive.botDigest,
      archiveSha256: archive.archiveSha256,
      compressedBytes: archive.compressedBytes,
      createdAt: '2026-12-01T00:00:00Z',
      manifest: { displayName: 'Future Bot' },
      publisher: { displayName: 'Alex' },
      publishedAt: '2026-12-01T00:00:00Z'
    }
    const grant = { url: secretUrl, expiresAt: '2099-01-01T00:00:00.000Z' }
    const downloadFail = reviewService(async (input) => {
      const url = String(input)
      if (url.endsWith('/v1/bot-shares/share_fake_2')) {
        return Response.json({ share: { version } })
      }
      if (url.endsWith('/download-grants')) {
        return Response.json({ grant, version })
      }
      return new Response('<html>oops</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      })
    }, downloadRoot)
    await expect(downloadFail.review('share_fake_2')).rejects.toThrow(
      'skill-download-content-type-invalid'
    )
    expect(warn).toHaveBeenCalledTimes(1)
    const downloadLog = String(warn.mock.calls[0]?.[0] ?? '')
    expect(downloadLog).toContain('step=download')
    expect(downloadLog).toContain('code=skill-download-content-type-invalid')
    expect(downloadLog).not.toContain('https://')
    expect(downloadLog).not.toContain(secretToken)

    // 3. unpack failure (newer schema archive)
    warn.mockClear()
    const unpackFail = reviewService(async (input) => {
      const url = String(input)
      if (url.endsWith('/v1/bot-shares/share_fake_3')) {
        return Response.json({ share: { version } })
      }
      if (url.endsWith('/download-grants')) {
        return Response.json({ grant, version })
      }
      return new Response(new Uint8Array(archive.bytes), {
        status: 200,
        headers: {
          'content-type': SKILL_PACKAGE_CONTENT_TYPE,
          'content-length': String(archive.compressedBytes)
        }
      })
    }, downloadRoot)
    await expect(unpackFail.review('share_fake_3')).rejects.toThrow(BOT_PACKAGE_NEWER_ERROR)
    expect(warn).toHaveBeenCalledTimes(1)
    const unpackLog = String(warn.mock.calls[0]?.[0] ?? '')
    expect(unpackLog).toContain('step=unpack')
    expect(unpackLog).toContain(`code=${BOT_PACKAGE_NEWER_ERROR}`)
    expect(unpackLog).not.toContain('https://')
    expect(unpackLog).not.toContain(secretToken)
    expect(unpackLog).not.toContain('Secret Soul Text')

    // 4. arbitrary error message containing URL and token is scrubbed to code=unknown
    warn.mockClear()
    const unknownFail = reviewService(async () => {
      throw new Error(`Unexpected error contacting ${secretUrl} token=${secretToken}`)
    }, downloadRoot)
    await expect(unknownFail.review('share_fake_4')).rejects.toThrow('Unexpected error')
    expect(warn).toHaveBeenCalledTimes(1)
    const unknownLog = String(warn.mock.calls[0]?.[0] ?? '')
    expect(unknownLog).toContain('step=resolve')
    expect(unknownLog).toContain('code=unknown')
    expect(unknownLog).not.toContain('https://')
    expect(unknownLog).not.toContain(secretToken)
  } finally {
    warn.mockRestore()
  }
})
