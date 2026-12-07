import { beforeEach, expect, it, vi } from 'vitest'

// A paired server that names what it saves as the upload asked, or itself when no name came.
const server = vi.hoisted(() => {
  const uploads = new Map<string, { fileName?: string; data: string }>()
  let next = 0
  type Params = { fileName?: unknown; uploadId?: unknown; contentBase64?: unknown }
  const call = async (_userData: string, _env: string, method: string, p: Params) => {
    if (method === 'clipboard.startImageUpload') {
      const uploadId = `u${(next += 1)}`
      uploads.set(uploadId, {
        ...(typeof p.fileName === 'string' ? { fileName: p.fileName } : {}),
        data: ''
      })
      return { ok: true, result: { uploadId } }
    }
    const upload = uploads.get(String(p.uploadId))!
    if (method === 'clipboard.appendImageUploadChunk') {
      upload.data += String(p.contentBase64)
      return { ok: true, result: null }
    }
    if (method === 'clipboard.commitImageUpload') {
      return { ok: true, result: `/tmp/${upload.fileName ?? 'orca-paste-1.png'}` }
    }
    return { ok: true, result: null }
  }
  return { uploads, call }
})
vi.mock('../../ipc/runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: server.call
}))

import { saveClipboardImageBufferInRuntime } from './clipboard-runtime-image-upload'

beforeEach(() => server.uploads.clear())

it('saves a notes image on a paired server under the name the notes text gives it', async () => {
  const path = await saveClipboardImageBufferInRuntime(
    '/user-data',
    'env-1',
    Buffer.from('png bytes'),
    null,
    'demo-0_01.2s-notes.png'
  )
  expect(path).toBe('/tmp/demo-0_01.2s-notes.png')
})

it('a plain paste carries no name, and the server names it', async () => {
  const path = await saveClipboardImageBufferInRuntime('/user-data', 'env-1', Buffer.from('png'))
  expect(path).toBe('/tmp/orca-paste-1.png')
})
