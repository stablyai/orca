import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { downloadDrive, readDrive } from './google-drive-read'

type File = {
  id: string
  name: string
  mimeType: string
  modifiedTime?: string
  shortcutDetails?: { targetId: string; targetMimeType?: string; targetResourceKey?: string }
  resourceKey?: string
  body?: string
}

function drive(files: Map<string, File>): GoogleApi {
  const visibleFile = (url: string, headers?: Record<string, string>) => {
    const file = files.get(new URL(url).pathname.split('/')[4] ?? '')
    return file &&
      (!file.resourceKey ||
        new Headers(headers).get('X-Goog-Drive-Resource-Keys') === `${file.id}/${file.resourceKey}`)
      ? file
      : undefined
  }
  return {
    email: 'shortcut-reader@example.test',
    find: async (_service, url, read, headers) => {
      const file = visibleFile(url, headers)
      if (!file) {
        return null
      }
      const { body: _body, resourceKey: _key, shortcutDetails, ...metadata } = file
      return read({
        ...metadata,
        ...(new URL(url).searchParams.get('fields')?.includes('shortcutDetails')
          ? { shortcutDetails }
          : {})
      })
    },
    bytes: async (_service, url, options) => {
      const file = visibleFile(url, options?.headers)
      if (!file?.body) {
        throw new Error('Content is unavailable')
      }
      const request = new URL(url)
      const document = file.mimeType === 'application/vnd.google-apps.document'
      if (
        document
          ? !request.pathname.endsWith('/export') || !request.searchParams.has('mimeType')
          : request.searchParams.get('alt') !== 'media'
      ) {
        throw new Error('Wrong file content endpoint')
      }
      return Buffer.from(file.body)
    },
    get: async () => {
      throw new Error('Unexpected GET')
    },
    send: async () => {
      throw new Error('Unexpected write')
    }
  }
}

it('reads the current shortcut target with its own resource key and version', async () => {
  const target: File = {
    id: 'shortcut-target-text-file',
    name: 'Current notes.txt',
    mimeType: 'text/plain',
    modifiedTime: '2026-01-02T00:00:00Z',
    resourceKey: 'target-key',
    body: `${'a'.repeat(16_000)}end`
  }
  const shortcut: File = {
    id: 'shortcut-to-current-notes',
    name: 'Old notes.pdf',
    mimeType: 'application/vnd.google-apps.shortcut',
    modifiedTime: '2026-01-01T00:00:00Z',
    shortcutDetails: {
      targetId: target.id,
      targetMimeType: 'application/pdf',
      targetResourceKey: target.resourceKey
    }
  }
  const files = new Map([target, shortcut].map((file) => [file.id, file]))
  const api = drive(files)
  const page = await readDrive(api, { ref: shortcut.id })
  expect(page.file).toMatchObject({
    id: target.id,
    name: 'Current notes.txt',
    mimeType: 'text/plain'
  })
  expect(page.text).toBe('a'.repeat(16_000))
  expect(page.ref).toBe(
    'https://drive.google.com/file/d/shortcut-target-text-file/view?resourcekey=target-key'
  )
  expect((await readDrive(api, { ref: page.ref ?? '', offset: page.nextOffset })).text).toBe('end')

  target.modifiedTime = '2026-01-03T00:00:00Z'
  target.body = 'Updated target'
  expect((await readDrive(api, { ref: shortcut.id })).text).toBe('Updated target')
  files.delete(target.id)
  await expect(readDrive(api, { ref: shortcut.id })).rejects.toThrow(
    'No Drive file shortcut-target-text-file'
  )
})

it('downloads the target file and exports Google documents using the target name', async () => {
  const target: File = {
    id: 'shortcut-target-google-doc',
    name: 'Current plan',
    mimeType: 'application/vnd.google-apps.document',
    resourceKey: 'document-key',
    body: 'Document export bytes'
  }
  const shortcut: File = {
    id: 'shortcut-to-google-document',
    name: 'Old plan',
    mimeType: 'application/vnd.google-apps.shortcut',
    shortcutDetails: { targetId: target.id, targetResourceKey: target.resourceKey }
  }
  const direct: File = {
    id: 'ordinary-direct-text-file',
    name: 'readme.txt',
    mimeType: 'text/plain',
    body: 'Direct file'
  }
  const api = drive(new Map([target, shortcut, direct].map((file) => [file.id, file])))
  const downloaded = await downloadDrive(api, shortcut.id)
  expect(downloaded.name).toBe('Current plan.docx')
  expect(downloaded.file.id).toBe(target.id)
  expect(Buffer.from(downloaded.data, 'base64').toString()).toBe('Document export bytes')
  expect((await readDrive(api, { ref: direct.id })).text).toBe('Direct file')
  expect(Buffer.from((await downloadDrive(api, direct.id)).data, 'base64').toString()).toBe(
    'Direct file'
  )
})
