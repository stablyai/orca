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
const { googleDownloadLimits } = await import('./google-caller-api')

const NOW = 1_800_000_000_000
const EMAIL = 'reader@example.com'
const DRIVE_ID = '1AbCdefghijklmnopqrstuvwx'
const LOCAL = {}
const PAIRED = { pairedDeviceId: 'laptop', clientCapabilities: ['rpc.staged-reply.v1'] as const }
const OLDER_PAIRED = { pairedDeviceId: 'laptop', clientCapabilities: [] }

function apiHolding(file: Buffer) {
  return googleApi(EMAIL, {
    now: () => NOW,
    http: async (input) => {
      const url = String(input)
      if (url.includes('alt=media')) {
        return new Response(new Uint8Array(file))
      }
      if (url.includes('/attachments/')) {
        return Response.json({ data: file.toString('base64url') })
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
                body: { attachmentId: 'a1', size: file.length }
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

it('saves a file up to 25 MB, or 2.9 MB for a paired client that reads one reply', async () => {
  const deck = Buffer.alloc(5_500_000, 'deck\0\xff', 'latin1')
  const api = await apiHolding(deck)
  for (const caller of [LOCAL, PAIRED]) {
    const limits = googleDownloadLimits(caller)
    const mail = await downloadGmailAttachment(api, 'gmail:att:m1:1', limits)
    const drive = await downloadDrive(api, DRIVE_ID, limits)
    expect(Buffer.from(mail.data, 'base64').equals(deck)).toBe(true)
    expect(Buffer.from(drive.data, 'base64').equals(deck)).toBe(true)
  }

  const older = googleDownloadLimits(OLDER_PAIRED)
  await expect(downloadGmailAttachment(api, 'gmail:att:m1:1', older)).rejects.toThrow('2.9 MB')
  await expect(downloadDrive(api, DRIVE_ID, older)).rejects.toThrow('2.9 MB')

  const huge = await apiHolding(Buffer.alloc(25_000_001))
  const limits = googleDownloadLimits(LOCAL)
  await expect(downloadGmailAttachment(huge, 'gmail:att:m1:1', limits)).rejects.toThrow('25 MB')
  await expect(downloadDrive(huge, DRIVE_ID, limits)).rejects.toThrow('25 MB')
})
