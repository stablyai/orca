import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({ ...(await actual<typeof os>()), homedir: () => home.dir }))

const { saveGoogleAccount } = await import('./google-credential-store')
const { googleApi } = await import('./google-api-client')
const { listDrivePermissions } = await import('./google-drive-access')
const { DrivePermissionsParams } =
  await import('../../shared/rpc-contract/google-drive-access-params')
const NOW = 1_800_000_000_000
const EMAIL = 'owner@example.com'
const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz'
const KEY = '0-link-key'
const REF = `https://drive.google.com/file/d/${ID}/view?resourcekey=${KEY}`
const FILE = { id: ID, name: 'Shared plan', mimeType: 'text/plain' }

beforeEach(async () => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-drive-access-'))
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

it('keeps permission identity, inheritance and resource keys across opaque-token pages', async () => {
  const pageToken = 'next/page+opaque&part=2'
  const inherited = {
    id: 'team-permission',
    type: 'group',
    role: 'writer',
    emailAddress: 'team@example.com',
    permissionDetails: [{ inherited: true, inheritedFrom: 'parent-folder', role: 'writer' }]
  }
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      expect(new Headers(init?.headers).get('X-Goog-Drive-Resource-Keys')).toBe(`${ID}/${KEY}`)
      expect(url.searchParams.get('supportsAllDrives')).toBe('true')
      expect(init?.method).toBe('GET')
      if (url.pathname === `/drive/v3/files/${ID}`) {
        return Response.json(FILE)
      }
      expect(url.pathname).toBe(`/drive/v3/files/${ID}/permissions`)
      expect(url.searchParams.get('pageSize')).toBe('2')
      expect(url.searchParams.get('fields')).toContain(
        'permissionDetails(inherited,inheritedFrom,role)'
      )
      if (!url.searchParams.has('pageToken')) {
        return Response.json({ permissions: [inherited], nextPageToken: pageToken })
      }
      expect(url.searchParams.get('pageToken')).toBe(pageToken)
      return Response.json({
        permissions: [
          { id: 'public-link', type: 'anyone', role: 'reader', allowFileDiscovery: false }
        ]
      })
    }
  })
  const first = await listDrivePermissions(
    api,
    DrivePermissionsParams.parse({ ref: REF, limit: 2 })
  )
  expect(first.permissions).toEqual([inherited])
  expect(first.ref).toBe(REF)
  const second = await listDrivePermissions(
    api,
    DrivePermissionsParams.parse({ ref: first.ref, limit: 2, pageToken: first.nextPageToken })
  )
  expect(second.permissions).toEqual([
    { id: 'public-link', type: 'anyone', role: 'reader', allowFileDiscovery: false }
  ])
  expect(second.nextPageToken).toBeUndefined()
})
