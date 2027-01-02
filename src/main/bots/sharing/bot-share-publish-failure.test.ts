import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOT_SHARE_ERRORS } from '../../../shared/bots/sharing/bot-share-errors'
import { OrcaCloudRequestError } from '../../orca-profiles/cloud-auth/profile-cloud-request-error'
import {
  SKILL_CLOUD_UNCODED_ERROR,
  SkillCloudRequestError
} from '../../skills/cloud/skill-cloud-request-error'
import { makeTestBot } from '../bot.test-fixture'
import { useBotToolCredentialsRoot } from '../tools/bot-tool-credentials'
import { BotShareCandidates } from './bot-package-export'
import { type BotCloudAuth, BotShareClient } from './bot-share-client'
import { classifyBotSharePublishFailure } from './bot-share-failure'
import { BotShareService } from './bot-share-service'
import { readBotShareable } from './bot-share-sources'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-bot-share-publish-failure-test-'))
  useBotToolCredentialsRoot(join(root, 'credentials'))
})

afterEach(async () => {
  useBotToolCredentialsRoot(null)
  await rm(root, { recursive: true, force: true })
})

it('classifies publish/update transient and transport failures while preserving existing refusals and unknown errors', () => {
  for (const error of [
    new SkillCloudRequestError(408, SKILL_CLOUD_UNCODED_ERROR, 'Request timeout'),
    new SkillCloudRequestError(425, SKILL_CLOUD_UNCODED_ERROR, 'Too early'),
    new SkillCloudRequestError(429, 'skill_rate_limit_exceeded', 'Too many requests'),
    new SkillCloudRequestError(502, SKILL_CLOUD_UNCODED_ERROR, 'Bad gateway'),
    new SkillCloudRequestError(503, 'service_unavailable', 'Try later'),
    new OrcaCloudRequestError(408),
    new OrcaCloudRequestError(425),
    new OrcaCloudRequestError(429, 'rate_limited'),
    new OrcaCloudRequestError(502),
    new OrcaCloudRequestError(503, 'service_unavailable'),
    new Error('skill-cloud-request-timeout'),
    new Error('skill-cloud-upload-timeout'),
    new Error('skill-cloud-upload-failed'),
    Object.assign(new Error('skill-cloud-upload-failed'), { statusCode: 408 }),
    Object.assign(new Error('skill-cloud-upload-failed'), { statusCode: 425 }),
    Object.assign(new Error('skill-cloud-upload-failed'), { statusCode: 429 }),
    Object.assign(new Error('skill-cloud-upload-failed'), { statusCode: 503 }),
    Object.assign(new Error('aborted'), { name: 'AbortError' }),
    Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
    new TypeError('fetch failed'),
    new Error('Failed to fetch'),
    new Error('Proxy settings are invalid'),
    new Error('net::ERR_CONNECTION_RESET'),
    Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }),
    Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('self-signed'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
    })
  ]) {
    const mapped = classifyBotSharePublishFailure(error)
    expect(mapped instanceof Error ? mapped.message : '').toBe(BOT_SHARE_ERRORS.unreachable)
  }

  for (const error of [
    new Error(BOT_SHARE_ERRORS.blocked),
    new Error(BOT_SHARE_ERRORS.noteSecret),
    new Error(BOT_SHARE_ERRORS.expired),
    new Error(BOT_SHARE_ERRORS.prepareAgain),
    new Error(BOT_SHARE_ERRORS.stopped),
    new Error(BOT_SHARE_ERRORS.moved),
    new Error(BOT_SHARE_ERRORS.unavailable),
    new Error(BOT_SHARE_ERRORS.avatarRefused),
    new Error(BOT_SHARE_ERRORS.tooLarge),
    new Error(BOT_SHARE_ERRORS.signIn),
    new Error(BOT_SHARE_ERRORS.reconnect),
    new SkillCloudRequestError(400, 'skill_share_request_invalid', 'Bad request'),
    new OrcaCloudRequestError(400, 'invalid_request'),
    new OrcaCloudRequestError(401, 'unauthorized'),
    new OrcaCloudRequestError(403, 'forbidden'),
    new OrcaCloudRequestError(404, 'not_found'),
    Object.assign(new Error('skill-cloud-upload-failed'), { statusCode: 400 }),
    Object.assign(new Error('skill-cloud-upload-failed'), { statusCode: 403 }),
    Object.assign(new Error('disk full'), { code: 'ENOSPC' }),
    new Error('bot-cloud-published-version-mismatch'),
    new Error('unexpected publish failure')
  ]) {
    expect(classifyBotSharePublishFailure(error)).toBe(error)
  }
})

async function makePublishFixture(options: {
  soul?: string
  fetcher: typeof fetch
  auth?: BotCloudAuth
}) {
  const bot = makeTestBot({ id: '7a4c2d1e-9b3f-4e5a-8c6d-1f2e3a4b5c6d', name: 'Release Notes' })
  const home = join(root, `home-${Math.random().toString(36).slice(2)}`)
  await mkdir(home, { recursive: true })
  await writeFile(
    join(home, 'SOUL.md'),
    options.soul ?? '# Release Notes\nSecret Soul Text Should Never Appear In Logs\n'
  )
  const shareable = await readBotShareable({ bot, home, automations: [] })
  const candidates = new BotShareCandidates(
    join(root, `candidates-${Math.random().toString(36).slice(2)}`)
  )
  const service = new BotShareService({
    client: new BotShareClient({
      apiUrl: 'https://share.onorca.dev',
      fetcher: options.fetcher,
      auth:
        options.auth ??
        (async (operation) => ({
          status: 'ok',
          value: await operation('secret-bearer-token-12345', 'https://share.onorca.dev')
        }))
    }),
    candidates,
    readShareable: async () => shareable
  })
  const prepared = await service.prepare(bot, {}, { localOnly: true })
  return { bot, service, candidates, candidate: prepared.candidate }
}

it('classifies publish and update failures and emits one sanitized warning log without leaking secrets', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const secretToken = 'secret-publish-token-98765'
  const secretUploadUrl = `https://storage.example/upload?X-Goog-Signature=${secretToken}`
  const disposables: BotShareCandidates[] = []
  try {
    // 1. publish fails at upload-init with HTTP 503 carrying sensitive URL/token in body
    const init503 = await makePublishFixture({
      fetcher: async (input) => {
        const url = String(input)
        if (url.includes('/v1/bot-packages/by-name/')) {
          return Response.json({ code: 'skill_package_not_found' }, { status: 404 })
        }
        if (url.endsWith('/v1/skill-packages/uploads')) {
          return Response.json(
            {
              code: 'service_unavailable',
              message: `Upstream failed at ${secretUploadUrl} Bearer ${secretToken}`
            },
            { status: 503 }
          )
        }
        return Response.json({ code: 'skill_package_not_found' }, { status: 404 })
      }
    })
    disposables.push(init503.candidates)
    await expect(
      init503.service.publish(init503.bot, init503.candidate.candidateId, '')
    ).rejects.toThrow(BOT_SHARE_ERRORS.unreachable)
    expect(warn).toHaveBeenCalledTimes(1)
    const init503Log = String(warn.mock.calls[0]?.[0] ?? '')
    expect(init503Log).toContain('[bot-share] publish failed')
    expect(init503Log).toContain('step=upload-init')
    expect(init503Log).toContain('status=503')
    expect(init503Log).toContain('code=service_unavailable')
    expect(init503Log).not.toContain('https://')
    expect(init503Log).not.toContain(secretToken)
    expect(init503Log).not.toContain('Secret Soul Text')

    // 2. publish fails at upload-init with 429, timeout, fetch failed, and net::ERR_CONNECTION_RESET
    for (const [failFn, expectedCode] of [
      [
        async () => Response.json({ code: 'skill_rate_limit_exceeded' }, { status: 429 }),
        'code=skill_rate_limit_exceeded'
      ],
      [
        async () => {
          throw new Error('skill-cloud-request-timeout')
        },
        'code=skill-cloud-request-timeout'
      ],
      [
        async () => {
          throw new TypeError('fetch failed')
        },
        'code=unknown'
      ],
      [
        async () => {
          throw new Error('net::ERR_CONNECTION_RESET')
        },
        'code=net::ERR_CONNECTION_RESET'
      ]
    ] as const) {
      warn.mockClear()
      const fixture = await makePublishFixture({
        fetcher: async (input) => {
          const url = String(input)
          if (url.includes('/v1/bot-packages/by-name/')) {
            return Response.json({ code: 'skill_package_not_found' }, { status: 404 })
          }
          if (url.endsWith('/v1/skill-packages/uploads')) {
            return failFn()
          }
          return Response.json({ code: 'skill_package_not_found' }, { status: 404 })
        }
      })
      disposables.push(fixture.candidates)
      await expect(
        fixture.service.publish(fixture.bot, fixture.candidate.candidateId, '')
      ).rejects.toThrow(BOT_SHARE_ERRORS.unreachable)
      expect(warn).toHaveBeenCalledTimes(1)
      const log = String(warn.mock.calls[0]?.[0] ?? '')
      expect(log).toContain('step=upload-init')
      expect(log).toContain(expectedCode)
    }

    // 3. publish fails at direct storage upload (timeout -> unreachable, 503 -> unreachable, 403 -> unmapped)
    for (const scenario of [
      {
        uploadResult: async () => {
          throw new Error('skill-cloud-upload-timeout')
        },
        expectedError: BOT_SHARE_ERRORS.unreachable,
        expectedSnippet: 'code=skill-cloud-upload-timeout'
      },
      {
        uploadResult: async () => new Response('try later', { status: 503 }),
        expectedError: BOT_SHARE_ERRORS.unreachable,
        expectedSnippet: 'status=503 code=skill-cloud-upload-failed'
      },
      {
        uploadResult: async () => new Response('<Error>Forbidden</Error>', { status: 403 }),
        expectedError: 'skill-cloud-upload-failed',
        expectedSnippet: 'status=403 code=skill-cloud-upload-failed'
      }
    ]) {
      warn.mockClear()
      const fixture = await makePublishFixture({
        fetcher: async (input) => {
          const url = String(input)
          if (url.includes('/v1/bot-packages/by-name/')) {
            return Response.json({ code: 'skill_package_not_found' }, { status: 404 })
          }
          if (url.endsWith('/v1/skill-packages/uploads')) {
            return Response.json({
              upload: {
                id: 'upl_1',
                policy: { url: secretUploadUrl, fields: { key: 'pkg.tar.gz' } }
              }
            })
          }
          if (url === secretUploadUrl) {
            return scenario.uploadResult()
          }
          return Response.json({ code: 'not_found' }, { status: 404 })
        }
      })
      disposables.push(fixture.candidates)
      await expect(
        fixture.service.publish(fixture.bot, fixture.candidate.candidateId, '')
      ).rejects.toThrow(scenario.expectedError)
      expect(warn).toHaveBeenCalledTimes(1)
      const log = String(warn.mock.calls[0]?.[0] ?? '')
      expect(log).toContain('step=upload')
      expect(log).toContain(scenario.expectedSnippet)
      expect(log).not.toContain('https://')
      expect(log).not.toContain(secretToken)
    }

    // 4. existing cloud refusals and local blocks stay intact
    for (const [status, serverCode, expectedError] of [
      [400, 'skill_package_bot_avatar_invalid', BOT_SHARE_ERRORS.avatarRefused],
      [413, 'skill_package_compressed_size_limit', BOT_SHARE_ERRORS.tooLarge],
      [503, 'skill_package_bot_sharing_disabled', BOT_SHARE_ERRORS.unavailable]
    ] as const) {
      warn.mockClear()
      const fixture = await makePublishFixture({
        fetcher: async (input) => {
          const url = String(input)
          if (url.includes('/v1/bot-packages/by-name/')) {
            return Response.json({ code: 'skill_package_not_found' }, { status: 404 })
          }
          if (url.endsWith('/v1/skill-packages/uploads')) {
            return Response.json({ code: serverCode, message: 'refused' }, { status })
          }
          return Response.json({ code: 'skill_package_not_found' }, { status: 404 })
        }
      })
      disposables.push(fixture.candidates)
      await expect(
        fixture.service.publish(fixture.bot, fixture.candidate.candidateId, '')
      ).rejects.toThrow(expectedError)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0] ?? '')).toContain(`code=${expectedError}`)
    }

    // 5. prepareAgain and blocked secret checks stay intact
    warn.mockClear()
    const prepareAgainFixture = await makePublishFixture({
      fetcher: async () => Response.json({ package: { id: 'pkg_other_window_1' } })
    })
    disposables.push(prepareAgainFixture.candidates)
    await expect(
      prepareAgainFixture.service.publish(
        prepareAgainFixture.bot,
        prepareAgainFixture.candidate.candidateId,
        ''
      )
    ).rejects.toThrow(BOT_SHARE_ERRORS.prepareAgain)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0] ?? '')).toContain('step=lookup')
    expect(String(warn.mock.calls[0]?.[0] ?? '')).toContain(`code=${BOT_SHARE_ERRORS.prepareAgain}`)

    warn.mockClear()
    const blockedFixture = await makePublishFixture({
      soul: '# Release Notes\nOPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz1234567890\n',
      fetcher: async () => Response.json({})
    })
    disposables.push(blockedFixture.candidates)
    await expect(
      blockedFixture.service.publish(blockedFixture.bot, blockedFixture.candidate.candidateId, '')
    ).rejects.toThrow(BOT_SHARE_ERRORS.blocked)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0] ?? '')).toContain(`code=${BOT_SHARE_ERRORS.blocked}`)
    expect(String(warn.mock.calls[0]?.[0] ?? '')).not.toContain('sk-proj-')

    // 6. unknown non-network error stays unmapped and scrubs secret URL/token from log
    warn.mockClear()
    const unknownFixture = await makePublishFixture({
      fetcher: async (input) => {
        if (String(input).includes('/v1/bot-packages/by-name/')) {
          throw new Error(`Unexpected failure at ${secretUploadUrl} token=${secretToken}`)
        }
        return Response.json({})
      }
    })
    disposables.push(unknownFixture.candidates)
    await expect(
      unknownFixture.service.publish(unknownFixture.bot, unknownFixture.candidate.candidateId, '')
    ).rejects.toThrow('Unexpected failure')
    expect(warn).toHaveBeenCalledTimes(1)
    const unknownLog = String(warn.mock.calls[0]?.[0] ?? '')
    expect(unknownLog).toContain('step=lookup')
    expect(unknownLog).toContain('code=unknown')
    expect(unknownLog).not.toContain('https://')
    expect(unknownLog).not.toContain(secretToken)

    // 7. update() classifies 503 at repoint step and preserves stopped/moved
    for (const [repointStatus, repointBody, expectedError, expectedLogSnippet] of [
      [
        503,
        { code: 'service_unavailable', message: `Down ${secretUploadUrl}` },
        BOT_SHARE_ERRORS.unreachable,
        'status=503 code=service_unavailable'
      ],
      [
        404,
        { code: 'skill_share_not_found' },
        BOT_SHARE_ERRORS.stopped,
        `code=${BOT_SHARE_ERRORS.stopped}`
      ],
      [
        409,
        { code: 'skill_share_version_mismatch' },
        BOT_SHARE_ERRORS.moved,
        `code=${BOT_SHARE_ERRORS.moved}`
      ]
    ] as const) {
      warn.mockClear()
      let candidateDigest = ''
      let candidateArchiveSha = ''
      let candidatePackageId = ''
      let candidateCompressedBytes = 0
      const fixture = await makePublishFixture({
        fetcher: async (input, init) => {
          const url = String(input)
          if (url.includes('/v1/bot-packages/by-name/')) {
            return Response.json({ package: { id: candidatePackageId } })
          }
          if (url.endsWith('/v1/skill-packages/uploads')) {
            return Response.json({
              upload: {
                id: 'upl_update_1',
                policy: { url: secretUploadUrl, fields: { key: 'pkg.tar.gz' } }
              }
            })
          }
          if (url === secretUploadUrl) {
            return new Response(null, { status: 204 })
          }
          if (url.endsWith('/finalize')) {
            return Response.json({
              version: {
                packageId: candidatePackageId,
                versionId: 'ver_new_2',
                name: 'bot-7a4c2d1e9b3f4e5a8c6d1f2e3a4b5c6d',
                description: 'Release Notes',
                packageDigest: candidateDigest,
                archiveSha256: candidateArchiveSha,
                compressedBytes: candidateCompressedBytes,
                createdAt: '2026-12-20T00:00:00Z',
                manifest: { displayName: 'Release Notes' }
              }
            })
          }
          if (init?.method === 'PATCH' && url.endsWith('/v1/bot-shares/share_live_1')) {
            return Response.json(repointBody, { status: repointStatus })
          }
          return Response.json({ code: 'not_found' }, { status: 404 })
        }
      })
      disposables.push(fixture.candidates)
      candidateDigest = fixture.candidate.botDigest
      candidateArchiveSha = fixture.candidate.archiveSha256
      candidatePackageId = fixture.candidate.packageId
      candidateCompressedBytes = fixture.candidate.compressedBytes

      await expect(
        fixture.service.update(fixture.bot, fixture.candidate.candidateId, '', {
          shareId: 'share_live_1',
          expectedVersionId: 'ver_old_1'
        })
      ).rejects.toThrow(expectedError)
      expect(warn).toHaveBeenCalledTimes(1)
      const updateLog = String(warn.mock.calls[0]?.[0] ?? '')
      expect(updateLog).toContain('[bot-share] update failed')
      expect(updateLog).toContain('step=update')
      expect(updateLog).toContain(expectedLogSnippet)
      expect(updateLog).not.toContain('https://')
      expect(updateLog).not.toContain(secretToken)
      expect(updateLog).not.toContain('share_live_1')
    }

    // 8. session refresh OrcaCloudRequestError: transient 503 -> unreachable, non-transient 400 stays unchanged
    warn.mockClear()
    const auth503Fixture = await makePublishFixture({
      fetcher: async () => Response.json({}),
      auth: async () => {
        throw new OrcaCloudRequestError(503, 'service_unavailable')
      }
    })
    disposables.push(auth503Fixture.candidates)
    await expect(
      auth503Fixture.service.publish(auth503Fixture.bot, auth503Fixture.candidate.candidateId, '')
    ).rejects.toThrow(BOT_SHARE_ERRORS.unreachable)
    expect(warn).toHaveBeenCalledTimes(1)
    const auth503Log = String(warn.mock.calls[0]?.[0] ?? '')
    expect(auth503Log).toContain('step=lookup')
    expect(auth503Log).toContain('status=503')
    expect(auth503Log).toContain('code=service_unavailable')

    warn.mockClear()
    const auth400Error = new OrcaCloudRequestError(400, 'invalid_grant')
    const auth400Fixture = await makePublishFixture({
      fetcher: async () => Response.json({}),
      auth: async () => {
        throw auth400Error
      }
    })
    disposables.push(auth400Fixture.candidates)
    await expect(
      auth400Fixture.service.publish(auth400Fixture.bot, auth400Fixture.candidate.candidateId, '')
    ).rejects.toBe(auth400Error)
    expect(warn).toHaveBeenCalledTimes(1)
    const auth400Log = String(warn.mock.calls[0]?.[0] ?? '')
    expect(auth400Log).toContain('step=lookup')
    expect(auth400Log).toContain('status=400')
    expect(auth400Log).toContain('code=invalid_grant')

    // 9. release failure after commit logs step=release (not share/update) and preserves rethrow
    warn.mockClear()
    let releaseDigest = ''
    let releaseArchiveSha = ''
    let releasePackageId = ''
    let releaseCompressedBytes = 0
    const releaseFailFixture = await makePublishFixture({
      fetcher: async (input, init) => {
        const url = String(input)
        if (url.includes('/v1/bot-packages/by-name/')) {
          return Response.json({ package: { id: releasePackageId } })
        }
        if (url.endsWith('/v1/skill-packages/uploads')) {
          return Response.json({
            upload: {
              id: 'upl_release_1',
              policy: { url: secretUploadUrl, fields: { key: 'pkg.tar.gz' } }
            }
          })
        }
        if (url === secretUploadUrl) {
          return new Response(null, { status: 204 })
        }
        if (url.endsWith('/finalize')) {
          return Response.json({
            version: {
              packageId: releasePackageId,
              versionId: 'ver_release_1',
              name: 'bot-7a4c2d1e9b3f4e5a8c6d1f2e3a4b5c6d',
              description: 'Release Notes',
              packageDigest: releaseDigest,
              archiveSha256: releaseArchiveSha,
              compressedBytes: releaseCompressedBytes,
              createdAt: '2026-12-20T00:00:00Z',
              manifest: { displayName: 'Release Notes' }
            }
          })
        }
        if (
          init?.method === 'POST' &&
          url.endsWith(`/v1/bot-packages/${releasePackageId}/shares`)
        ) {
          return Response.json({
            share: {
              id: 'share_new_1',
              url: 'https://share.onorca.dev/b/share_new_1',
              pinnedVersionId: 'ver_release_1',
              created: true
            }
          })
        }
        return Response.json({ code: 'not_found' }, { status: 404 })
      }
    })
    disposables.push(releaseFailFixture.candidates)
    releaseDigest = releaseFailFixture.candidate.botDigest
    releaseArchiveSha = releaseFailFixture.candidate.archiveSha256
    releasePackageId = releaseFailFixture.candidate.packageId
    releaseCompressedBytes = releaseFailFixture.candidate.compressedBytes
    const releaseError = Object.assign(new Error('cleanup busy'), { code: 'EBUSY' })
    vi.spyOn(releaseFailFixture.candidates, 'release').mockRejectedValueOnce(releaseError)
    await expect(
      releaseFailFixture.service.publish(
        releaseFailFixture.bot,
        releaseFailFixture.candidate.candidateId,
        ''
      )
    ).rejects.toBe(releaseError)
    expect(warn).toHaveBeenCalledTimes(1)
    const releaseLog = String(warn.mock.calls[0]?.[0] ?? '')
    expect(releaseLog).toContain('[bot-share] publish failed')
    expect(releaseLog).toContain('step=release')
    expect(releaseLog).not.toContain('step=share')
    expect(releaseLog).toContain('code=EBUSY')
  } finally {
    warn.mockRestore()
    for (const c of disposables) {
      await c.dispose()
    }
  }
})
