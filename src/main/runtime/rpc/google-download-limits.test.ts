import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const { saveGoogleAccount } = await import('../../google/google-credential-store')
const { googleApi } = await import('../../google/google-api-client')
const { downloadGmailAttachment } = await import('../../google/google-gmail-read')
const { downloadDrive } = await import('../../google/google-drive-read')
const { googleDownloadLimits, googleDownloadReply, readGoogleDownloadPart } =
  await import('./google-download-parts')

const NOW = 1_800_000_000_000
const EMAIL = 'reader@example.com'
const DRIVE_ID = '1AbCdefghijklmnopqrstuvwx'
const IN_PARTS = { inParts: true } as const

function apiHolding(file: Buffer, { reportsSize = true } = {}) {
  return googleApi(EMAIL, {
    now: () => NOW,
    http: async (input) => {
      const url = String(input)
      if (url.includes('alt=media')) {
        return new Response(new Uint8Array(file))
      }
      if (url.includes('/attachments/')) {
        // Printed as Google prints it, with a nested key of the same name and the padding escaped.
        const answer = {
          size: file.length,
          meta: [{ data: 'AAAA' }],
          data: file.toString('base64')
        }
        return new Response(
          JSON.stringify(answer, null, 2)
            .replaceAll('=', '\\u003d')
            .replaceAll('+', '-')
            .replaceAll('/', '_')
        )
      }
      return Response.json(
        url.includes('/messages/')
          ? {
              id: 'm1',
              threadId: 'm1',
              payload: {
                partId: '1',
                mimeType: 'application/pdf',
                filename: 'deck.pdf',
                body: { attachmentId: 'a1', ...(reportsSize ? { size: file.length } : {}) }
              }
            }
          : { id: DRIVE_ID, name: 'deck.pdf', mimeType: 'application/pdf' }
      )
    }
  })
}

beforeEach(async () => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-download-limits-'))
  await saveGoogleAccount({
    email: EMAIL,
    client: { clientId: 'id', clientSecret: 'secret' },
    refreshToken: 'refresh',
    accessToken: 'access',
    expiresAt: NOW + 3_600_000,
    grantedScopes: [],
    status: 'connected',
    services: [],
    connectedAt: NOW
  })
})

afterEach(() => rmSync(home.dir, { recursive: true, force: true }))

it('hands a file up to 25 MB to its caller in parts, and 2.9 MB to one that reads a single reply', async () => {
  const deck = Buffer.alloc(5_500_000, 'deck\0\xff', 'latin1')
  const api = await apiHolding(deck)
  const limits = googleDownloadLimits(IN_PARTS)
  for (const file of [
    await downloadGmailAttachment(api, 'gmail:att:m1:1', limits),
    await downloadDrive(api, DRIVE_ID, limits)
  ]) {
    const reply = googleDownloadReply(IN_PARTS, file)
    if (!('downloadId' in reply)) {
      throw new Error('the file came back whole')
    }
    const { downloadId } = reply
    const parts = Array.from({ length: reply.partCount }, (_, part) =>
      readGoogleDownloadPart({ downloadId, part })
    )
    expect(Buffer.from(parts.map(({ data }) => data).join(''), 'base64').equals(deck)).toBe(true)
    expect(() => readGoogleDownloadPart({ downloadId, part: 0 })).toThrow('is gone')
  }

  const oneReply = googleDownloadLimits({})
  await expect(downloadGmailAttachment(api, 'gmail:att:m1:1', oneReply)).rejects.toThrow('2.9 MB')
  await expect(downloadDrive(api, DRIVE_ID, oneReply)).rejects.toThrow('2.9 MB')
  const note = await downloadDrive(await apiHolding(Buffer.from('note')), DRIVE_ID, oneReply)
  expect(googleDownloadReply({}, note)).toMatchObject({ data: 'bm90ZQ==' })

  const oversized = Buffer.alloc(25_000_001)
  const huge = await apiHolding(oversized)
  await expect(downloadGmailAttachment(huge, 'gmail:att:m1:1', limits)).rejects.toThrow('25 MB')
  const unsized = await apiHolding(oversized, { reportsSize: false })
  await expect(downloadGmailAttachment(unsized, 'gmail:att:m1:1', limits)).rejects.toThrow('25 MB')
  await expect(downloadDrive(huge, DRIVE_ID, limits)).rejects.toThrow('25 MB')
})
