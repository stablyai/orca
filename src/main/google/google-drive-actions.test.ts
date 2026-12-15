import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({ ...(await actual<typeof os>()), homedir: () => home.dir }))

const { saveGoogleAccount } = await import('./google-credential-store')
const { googleApi } = await import('./google-api-client')
const { renameDrive, copyDrive, trashDrive, restoreDrive, shortcutDrive } =
  await import('./google-drive-actions')
const {
  DriveRenameParams,
  DriveCopyParams,
  DriveTrashParams,
  DriveRestoreParams,
  DriveShortcutParams
} = await import('../../shared/rpc-contract/google-drive-actions-params')

const { searchDrive } = await import('./google-drive')
const { DriveSearchParams } = await import('../../shared/rpc-contract/google-files-params')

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

it('copies bytes into a separate destination file while preserving both link resource keys', async () => {
  const folderId = '1FolderForSharedDestination'
  const folderKey = '0-folder-key'
  const original = {
    id: ID,
    name: 'Template',
    mimeType: 'application/vnd.google-apps.document',
    parents: ['old'],
    bytes: 'original text'
  }
  let copied: unknown
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      const keys = new Headers(init?.headers).get('X-Goog-Drive-Resource-Keys')
      if (init?.method === 'GET') {
        if (url.pathname.endsWith(folderId) && keys === `${folderId}/${folderKey}`) {
          return Response.json({
            id: folderId,
            name: 'Shared',
            mimeType: 'application/vnd.google-apps.folder'
          })
        }
        if (url.pathname.endsWith(ID) && keys === `${ID}/${KEY}`) {
          return Response.json(original)
        }
        return Response.json({ error: { code: 404 } }, { status: 404 })
      }
      expect(url.pathname).toBe(`/drive/v3/files/${ID}/copy`)
      expect(url.searchParams.get('supportsAllDrives')).toBe('true')
      expect(keys).toBe(`${ID}/${KEY},${folderId}/${folderKey}`)
      expect(init?.method).toBe('POST')
      const metadata = JSON.parse(String(init?.body))
      expect(metadata).toEqual({ name: 'Working copy', parents: [folderId] })
      copied = { ...original, ...metadata, id: 'new-file' }
      return Response.json(copied)
    }
  })
  const result = await copyDrive(
    api,
    DriveCopyParams.parse({
      ref: REF,
      name: 'Working copy',
      folder: `https://drive.google.com/drive/folders/${folderId}?resourcekey=${folderKey}`
    })
  )
  expect(result.file).toMatchObject({ id: 'new-file', name: 'Working copy' })
  expect(copied).toMatchObject({ bytes: 'original text', parents: [folderId] })
  expect(original).toEqual({
    id: ID,
    name: 'Template',
    mimeType: 'application/vnd.google-apps.document',
    parents: ['old'],
    bytes: 'original text'
  })
})

it('trashes only the named file while retaining the bytes and link needed to restore it', async () => {
  const stored = {
    id: ID,
    name: 'Old budget',
    mimeType: 'text/plain',
    trashed: false,
    bytes: 'preserved'
  }
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      expect(url.pathname).toBe(`/drive/v3/files/${ID}`)
      expect(new Headers(init?.headers).get('X-Goog-Drive-Resource-Keys')).toBe(`${ID}/${KEY}`)
      expect(init?.method).toBe('PATCH')
      const body = JSON.parse(String(init?.body))
      expect(body).toEqual({ trashed: true })
      Object.assign(stored, body)
      return Response.json(stored)
    }
  })
  const result = await trashDrive(api, DriveTrashParams.parse({ ref: REF }))
  expect(result).toMatchObject({ file: { id: ID, name: 'Old budget' }, done: 'Moved to trash' })
  expect(stored).toEqual({
    id: ID,
    name: 'Old budget',
    mimeType: 'text/plain',
    trashed: true,
    bytes: 'preserved'
  })
})

it('finds a trashed file and restores that same file without replacing its content', async () => {
  const stored = {
    id: ID,
    name: 'Recovered budget',
    mimeType: 'text/plain',
    trashed: true,
    bytes: 'unchanged'
  }
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      if (init?.method === 'GET') {
        expect(url.pathname).toBe('/drive/v3/files')
        expect(url.searchParams.get('q')).toBe('trashed = true')
        return Response.json({ files: stored.trashed ? [stored] : [] })
      }
      expect(url.pathname).toBe(`/drive/v3/files/${ID}`)
      expect(init?.method).toBe('PATCH')
      const body = JSON.parse(String(init?.body))
      expect(body).toEqual({ trashed: false })
      Object.assign(stored, body)
      return Response.json(stored)
    }
  })
  const found = await searchDrive(api, DriveSearchParams.parse({ trashed: true }))
  expect(found.files).toHaveLength(1)
  const restored = await restoreDrive(api, DriveRestoreParams.parse({ ref: found.files[0]?.id }))
  expect(restored.file).toMatchObject({ id: ID, name: 'Recovered budget' })
  expect(stored).toEqual({
    id: ID,
    name: 'Recovered budget',
    mimeType: 'text/plain',
    trashed: false,
    bytes: 'unchanged'
  })
})

it('creates a resource-keyed shortcut without moving or copying the original file', async () => {
  const target = {
    id: ID,
    name: 'Shared plan',
    mimeType: 'text/plain',
    parents: ['source-folder'],
    bytes: 'untouched'
  }
  const created: unknown[] = []
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      expect(new Headers(init?.headers).get('X-Goog-Drive-Resource-Keys')).toBe(`${ID}/${KEY}`)
      if (init?.method === 'GET') {
        expect(url.pathname).toBe(`/drive/v3/files/${ID}`)
        return Response.json(target)
      }
      expect(init?.method).toBe('POST')
      expect(url.pathname).toBe('/drive/v3/files')
      const metadata = JSON.parse(String(init?.body))
      expect(metadata).toEqual({
        name: 'Project plan',
        mimeType: 'application/vnd.google-apps.shortcut',
        parents: ['root'],
        shortcutDetails: { targetId: ID }
      })
      created.push(metadata)
      return Response.json({ id: 'new-shortcut', ...metadata })
    }
  })
  const result = await shortcutDrive(
    api,
    DriveShortcutParams.parse({ ref: REF, name: 'Project plan' })
  )
  expect(result.file).toMatchObject({
    id: 'new-shortcut',
    mimeType: 'application/vnd.google-apps.shortcut'
  })
  expect(target).toEqual({
    id: ID,
    name: 'Shared plan',
    mimeType: 'text/plain',
    parents: ['source-folder'],
    bytes: 'untouched'
  })
  target.mimeType = 'application/vnd.google-apps.shortcut'
  await expect(shortcutDrive(api, { ref: REF })).rejects.toThrow('original file or folder')
  expect(created).toHaveLength(1)
})
