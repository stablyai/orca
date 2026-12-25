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

const { saveGoogleAccount } = await import('./google-credential-store')
const { googleApi } = await import('./google-api-client')
const { createDoc } = await import('./google-docs')
const { makeFolder, moveDrive, searchDrive, shareDrive, uploadDrive } =
  await import('./google-drive')
const { downloadDrive, readDrive } = await import('./google-drive-read')

const NOW = 1_800_000_000_000
const EMAIL = 'reader@example.com'
const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz'
const KEY = '0-AbC_dEf-123'
const SHORTCUT = `${ID}shortcut`
const FOLDER = `${ID}folder`
const FILES: Record<
  string,
  { mimeType: string; name: string; body: string; shortcutDetails?: unknown }
> = {
  [ID]: { mimeType: 'text/plain', name: 'notes.txt', body: 'shared text' },
  [FOLDER]: { mimeType: 'application/vnd.google-apps.folder', name: 'Reports', body: '' },
  [`${ID}long`]: { mimeType: 'text/plain', name: 'long.txt', body: `${'a'.repeat(16_000)}end` },
  [`${ID}doc`]: {
    mimeType: 'application/vnd.google-apps.document',
    name: 'Plan',
    body: '# Plan'
  },
  [SHORTCUT]: {
    mimeType: 'application/vnd.google-apps.shortcut',
    name: 'Old plan.pdf',
    body: '',
    shortcutDetails: { targetId: `${ID}doc`, targetResourceKey: KEY }
  }
}

beforeEach(async () => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-drive-resource-key-'))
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

type UploadMetadata = { name?: string; mimeType?: string; parents: string[] }

function parseUploadMetadata(raw: string): UploadMetadata {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null) {
    return { parents: [] }
  }
  const name = 'name' in parsed && typeof parsed.name === 'string' ? parsed.name : undefined
  const mimeType =
    'mimeType' in parsed && typeof parsed.mimeType === 'string' ? parsed.mimeType : undefined
  const parents =
    'parents' in parsed && Array.isArray(parsed.parents)
      ? parsed.parents.filter((entry): entry is string => typeof entry === 'string')
      : []
  return { name, mimeType, parents }
}

// Drive answers 404 for a link-shared file unless the request names its id/key pair.
function multipartMetadata(body: BodyInit | null | undefined): UploadMetadata {
  const raw =
    body instanceof Uint8Array
      ? Buffer.from(body).toString('utf8')
      : typeof body === 'string'
        ? body
        : ''
  const match = /Content-Type: application\/json; charset=UTF-8\r\n\r\n([\s\S]*?)\r\n--/.exec(raw)
  return match?.[1] ? parseUploadMetadata(match[1]) : { parents: [] }
}

function hasAllKeys(header: string | null, ids: string[]): boolean {
  const pairs = new Set((header ?? '').split(',').filter(Boolean))
  return ids.every((id) => pairs.has(`${id}/${KEY}`))
}

async function linkOnlyDrive() {
  const sentKeys: (string | null)[] = []
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      const method = init?.method ?? 'GET'
      const id = decodeURIComponent(url.pathname.split('/')[4] ?? '')
      const file = FILES[id]
      const keys = new Headers(init?.headers).get('x-goog-drive-resource-keys')
      sentKeys.push(keys)
      if (method === 'POST' && url.pathname === '/upload/drive/v3/files') {
        const meta = multipartMetadata(init?.body)
        if (!hasAllKeys(keys, meta.parents)) {
          return Response.json({ error: { code: 404 } }, { status: 404 })
        }
        return Response.json({
          id: `${ID}created`,
          name: meta.name ?? 'untitled',
          mimeType: meta.mimeType ?? 'application/octet-stream'
        })
      }
      if (method === 'POST' && url.pathname === '/drive/v3/files') {
        const meta = parseUploadMetadata(typeof init?.body === 'string' ? init.body : '{}')
        if (!hasAllKeys(keys, meta.parents)) {
          return Response.json({ error: { code: 404 } }, { status: 404 })
        }
        return Response.json({
          id: `${ID}subdir`,
          name: meta.name ?? 'Folder',
          mimeType: meta.mimeType ?? 'application/vnd.google-apps.folder'
        })
      }
      if (method === 'PATCH' && file) {
        const dest = url.searchParams.get('addParents')
        const needed = [id, ...(dest ? [dest] : [])]
        if (!hasAllKeys(keys, needed)) {
          return Response.json({ error: { code: 404 } }, { status: 404 })
        }
        return Response.json({ id, name: file.name, mimeType: file.mimeType })
      }
      if (method === 'POST' && url.pathname.endsWith('/permissions') && file) {
        if (!hasAllKeys(keys, [id])) {
          return Response.json({ error: { code: 404 } }, { status: 404 })
        }
        return Response.json({ id: 'perm-1' })
      }
      if (
        url.pathname === '/drive/v3/files' &&
        url.searchParams.get('q')?.includes(`'${FOLDER}' in parents`)
      ) {
        const files = keys === `${FOLDER}/${KEY}` ? [{ id: ID, ...FILES[ID] }] : []
        return Response.json({ files })
      }
      if (!file || (id !== SHORTCUT && keys !== `${id}/${KEY}`)) {
        return Response.json({ error: { code: 404 } }, { status: 404 })
      }
      if (url.pathname.endsWith('/export') || url.searchParams.get('alt') === 'media') {
        return new Response(file.body)
      }
      const { body: _body, shortcutDetails, ...metadata } = file
      // Drive sends only the fields a request names.
      const fields = url.searchParams.get('fields') ?? ''
      return Response.json({
        id,
        ...metadata,
        ...(fields.includes('shortcutDetails') ? { shortcutDetails } : {})
      })
    }
  })
  return { api, sentKeys }
}

it('reads and downloads a link-shared file with the resource key from its link', async () => {
  const { api } = await linkOnlyDrive()
  const read = await readDrive(api, {
    ref: `https://drive.google.com/file/d/${ID}/view?usp=sharing&resourcekey=${KEY}`
  })
  expect(read.text).toBe('shared text')
  const doc = await downloadDrive(
    api,
    `https://docs.google.com/document/d/${ID}doc/edit?resourcekey=${KEY}`
  )
  expect(Buffer.from(doc.data, 'base64').toString()).toBe('# Plan')
})

it('lists a shared folder with the key in its link, keeping the key out of the folder summary', async () => {
  const { api } = await linkOnlyDrive()
  const result = await searchDrive(api, {
    in: `https://drive.google.com/drive/folders/${FOLDER}?usp=sharing&resourcekey=${KEY}`
  })
  expect(result.folder).toEqual({ id: FOLDER, name: 'Reports' })
  expect(result.files.map((file) => file.name)).toEqual(['notes.txt'])
})

it('keeps the resource key in the link it hands back for the next page', async () => {
  const { api } = await linkOnlyDrive()
  const first = await readDrive(api, {
    ref: `https://drive.google.com/file/d/${ID}long/view?resourcekey=${KEY}`
  })
  expect(first.ref).toBe(`https://drive.google.com/file/d/${ID}long/view?resourcekey=${KEY}`)
  const next = await readDrive(api, { ref: first.ref ?? '', offset: first.nextOffset })
  expect(next.text).toBe('end')
})

it('sends no resource key header for a bare id', async () => {
  const { api, sentKeys } = await linkOnlyDrive()
  await expect(readDrive(api, { ref: ID })).rejects.toThrow(`No Drive file ${ID}`)
  expect(sentKeys).toEqual([null])
})

it('reads and downloads a shortcut as its target, with the target resource key', async () => {
  const { api, sentKeys } = await linkOnlyDrive()
  const read = await readDrive(api, { ref: SHORTCUT })
  expect(read).toMatchObject({ file: { id: `${ID}doc`, name: 'Plan' }, text: '# Plan' })
  expect(read.ref).toBe(`https://drive.google.com/file/d/${ID}doc/view?resourcekey=${KEY}`)
  const doc = await downloadDrive(api, SHORTCUT)
  expect(doc.name).toBe('Plan.docx')
  expect(Buffer.from(doc.data, 'base64').toString()).toBe('# Plan')
  expect(sentKeys.filter((key) => key === null)).toHaveLength(2)
})

it('uploads, creates folders and creates docs inside a link-shared folder without leaking its key', async () => {
  const folderLink = `https://drive.google.com/drive/folders/${FOLDER}?usp=sharing&resourcekey=${KEY}`
  const { api, sentKeys } = await linkOnlyDrive()

  const uploaded = await uploadDrive(api, {
    name: 'brief.txt',
    data: Buffer.from('hello').toString('base64'),
    folder: folderLink
  })
  expect(uploaded.folder).toEqual({ id: FOLDER, name: 'Reports' })

  const subdir = await makeFolder(api, { name: 'Q4', in: folderLink })
  expect(subdir.folder).toEqual({ id: FOLDER, name: 'Reports' })

  const created = await createDoc(api, {
    title: 'Notes',
    markdown: '# Notes',
    folder: folderLink
  })
  expect(created.folder).toEqual({ id: FOLDER, name: 'Reports' })

  expect(sentKeys).toEqual(Array(6).fill(`${FOLDER}/${KEY}`))
})

it('moves a link-shared file into a link-shared folder using both resource keys', async () => {
  const fileLink = `https://drive.google.com/file/d/${ID}/view?usp=sharing&resourcekey=${KEY}`
  const folderLink = `https://drive.google.com/drive/folders/${FOLDER}?usp=sharing&resourcekey=${KEY}`
  const { api, sentKeys } = await linkOnlyDrive()

  const moved = await moveDrive(api, { ref: fileLink, folder: folderLink })
  expect(moved.file.id).toBe(ID)
  expect(moved.folder).toEqual({ id: FOLDER, name: 'Reports' })
  expect(sentKeys).toEqual([`${ID}/${KEY}`, `${FOLDER}/${KEY}`, `${ID}/${KEY},${FOLDER}/${KEY}`])
})

it('shares a link-shared file with the resource key from its link', async () => {
  const fileLink = `https://drive.google.com/file/d/${ID}/view?usp=sharing&resourcekey=${KEY}`
  const { api, sentKeys } = await linkOnlyDrive()

  const shared = await shareDrive(api, {
    ref: fileLink,
    with: ['peer@example.com'],
    role: 'reader',
    notify: false
  })
  expect(shared.file.id).toBe(ID)
  expect(sentKeys).toEqual([`${ID}/${KEY}`, `${ID}/${KEY}`])
})
