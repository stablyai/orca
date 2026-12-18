import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({ ...(await actual<typeof os>()), homedir: () => home.dir }))

const { saveGoogleAccount } = await import('./google-credential-store')
const { googleApi } = await import('./google-api-client')
const { listDrivePermissions, revokeDrivePermission, setDrivePermissionRole } =
  await import('./google-drive-access')
const { DrivePermissionsParams, DriveRevokeParams, DrivePermissionRoleParams } =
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

it('revokes only the named explicit grant and leaves owner and inherited access intact', async () => {
  const permissions = new Map([
    ['member/with+opaque-id', { id: 'member/with+opaque-id', type: 'user', role: 'writer' }],
    ['owner', { id: 'owner', type: 'user', role: 'owner' }],
    [
      'inherited',
      {
        id: 'inherited',
        type: 'group',
        role: 'reader',
        permissionDetails: [{ inherited: true, inheritedFrom: 'parent-folder' }]
      }
    ]
  ])
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      expect(new Headers(init?.headers).get('X-Goog-Drive-Resource-Keys')).toBe(`${ID}/${KEY}`)
      expect(url.searchParams.get('supportsAllDrives')).toBe('true')
      if (url.pathname === `/drive/v3/files/${ID}`) {
        return Response.json(FILE)
      }
      const encoded = url.pathname.slice(`/drive/v3/files/${ID}/permissions/`.length)
      const id = decodeURIComponent(encoded)
      const selected = permissions.get(id)
      if (!selected) {
        return Response.json({ error: { code: 404 } }, { status: 404 })
      }
      if (init?.method === 'GET') {
        return Response.json(selected)
      }
      expect(init?.method).toBe('DELETE')
      expect(init?.body).toBeUndefined()
      expect(encoded).toBe('member%2Fwith%2Bopaque-id')
      permissions.delete(id)
      return new Response(null, { status: 204 })
    }
  })
  const result = await revokeDrivePermission(
    api,
    DriveRevokeParams.parse({ ref: REF, permission: 'member/with+opaque-id' })
  )
  expect(result).toMatchObject({
    file: FILE,
    permission: { id: 'member/with+opaque-id' },
    done: 'Permission revoked'
  })
  expect([...permissions.keys()]).toEqual(['owner', 'inherited'])
  await expect(revokeDrivePermission(api, { ref: REF, permission: 'owner' })).rejects.toThrow(
    'Owner permissions'
  )
  await expect(revokeDrivePermission(api, { ref: REF, permission: 'inherited' })).rejects.toThrow(
    'inherited'
  )
  expect([...permissions.keys()]).toEqual(['owner', 'inherited'])
})

it('changes a grant in place without changing its identity, recipient or expiration', async () => {
  const stored = {
    id: 'member',
    type: 'user',
    role: 'writer',
    emailAddress: 'reader@example.com',
    expirationTime: '2027-01-01T00:00:00Z'
  }
  let writes = 0
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      expect(new Headers(init?.headers).get('X-Goog-Drive-Resource-Keys')).toBe(`${ID}/${KEY}`)
      if (url.pathname === `/drive/v3/files/${ID}`) {
        return Response.json(FILE)
      }
      expect(url.pathname).toBe(`/drive/v3/files/${ID}/permissions/member`)
      if (init?.method === 'GET') {
        return Response.json(stored)
      }
      expect(init?.method).toBe('PATCH')
      expect(url.searchParams.has('transferOwnership')).toBe(false)
      expect(url.searchParams.has('removeExpiration')).toBe(false)
      const body = JSON.parse(String(init?.body))
      expect(Object.keys(body)).toEqual(['role'])
      Object.assign(stored, body)
      writes++
      return Response.json(stored)
    }
  })
  for (const role of ['reader', 'commenter', 'writer'] as const) {
    const result = await setDrivePermissionRole(
      api,
      DrivePermissionRoleParams.parse({ ref: REF, permission: 'member', role })
    )
    expect(result.permission).toMatchObject({
      id: 'member',
      emailAddress: 'reader@example.com',
      role
    })
    expect(stored).toEqual({
      id: 'member',
      type: 'user',
      role,
      emailAddress: 'reader@example.com',
      expirationTime: '2027-01-01T00:00:00Z'
    })
  }
  expect(writes).toBe(3)
  await setDrivePermissionRole(api, { ref: REF, permission: 'member', role: 'writer' })
  expect(writes).toBe(3)
})
