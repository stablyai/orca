import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({ ...(await actual<typeof os>()), homedir: () => home.dir }))

const { saveGoogleAccount } = await import('./google-credential-store')
const { googleApi } = await import('./google-api-client')
const { renameDrive } = await import('./google-drive-actions')
const { DriveRenameParams } = await import('../../shared/rpc-contract/google-drive-actions-params')

const NOW = 1_800_000_000_000
const EMAIL = 'owner@example.com'
const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz'
const KEY = '0-shared-key'
const REF = `https://drive.google.com/file/d/${ID}/view?resourcekey=${KEY}`

beforeEach(async () => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-drive-actions-'))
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

it('renames a link-shared file without replacing its identity, bytes or parents', async () => {
  const stored = {
    id: ID,
    name: 'Draft.txt',
    mimeType: 'text/plain',
    parents: ['original-folder'],
    bytes: 'keep me'
  }
  const writes: { method: string; body: unknown }[] = []
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      if (
        url.pathname !== `/drive/v3/files/${ID}` ||
        new Headers(init?.headers).get('X-Goog-Drive-Resource-Keys') !== `${ID}/${KEY}`
      ) {
        return Response.json({ error: { code: 404 } }, { status: 404 })
      }
      expect(url.searchParams.get('supportsAllDrives')).toBe('true')
      const body = JSON.parse(String(init?.body))
      writes.push({ method: init?.method ?? '', body })
      Object.assign(stored, body)
      return Response.json(stored)
    }
  })
  const result = await renameDrive(
    api,
    DriveRenameParams.parse({ ref: REF, name: '最終版 "Q4".txt' })
  )
  expect(result.file).toMatchObject({ id: ID, name: '最終版 "Q4".txt', mimeType: 'text/plain' })
  expect(stored).toEqual({
    id: ID,
    name: '最終版 "Q4".txt',
    mimeType: 'text/plain',
    parents: ['original-folder'],
    bytes: 'keep me'
  })
  expect(writes).toEqual([{ method: 'PATCH', body: { name: '最終版 "Q4".txt' } }])
})
