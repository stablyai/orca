// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

// A paired server reached from the web client: it saves an upload under the name it was given, or
// names it itself when none came.
const server = vi.hoisted(() => {
  const uploads = new Map<string, { fileName?: string }>()
  let next = 0
  type Params = { fileName?: unknown; uploadId?: unknown }
  const envelope = async (method: string, p: Params) => {
    if (method !== 'clipboard.startImageUpload') {
      throw new Error(`unexpected ${method}`)
    }
    const uploadId = `u${(next += 1)}`
    uploads.set(uploadId, typeof p.fileName === 'string' ? { fileName: p.fileName } : {})
    return { ok: true, result: { uploadId } }
  }
  const result = async (method: string, p: Params) => {
    const upload = uploads.get(String(p.uploadId))!
    return method === 'clipboard.commitImageUpload'
      ? `/tmp/${upload.fileName ?? 'orca-paste-1.png'}`
      : null
  }
  return { uploads, envelope, result }
})
vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeEnvelope: server.envelope,
  callRuntimeResult: server.result
}))
vi.mock('../../runtime/client/web-runtime-session', () => ({
  requireActiveEnvironmentOrNull: () => ({ id: 'env-1' })
}))
vi.mock('../../../../../shared/native-chat/media-notes/generated-note-image-rows', () => ({
  generatedNoteImageRowsDecode: async () => true
}))

import { saveWebClipboardImageAsTempFile } from './web-clipboard-api'
import { takeBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'

beforeEach(() => server.uploads.clear())

const png = new Uint8Array([137, 80, 78, 71])

it('saves a video frame’s notes image from the web client under the name its notes text gives', async () => {
  const path = await saveWebClipboardImageAsTempFile({
    runtimeEnvironmentId: 'env-1',
    png,
    fileName: 'demo-0_01.2s-notes.png'
  })
  expect(path).toBe('/tmp/demo-0_01.2s-notes.png')
})

it('keeps the name on a web structured chat’s held image too', async () => {
  const token = await saveWebClipboardImageAsTempFile({
    forNativeChatDraft: true,
    forStructuredChat: true,
    png,
    fileName: 'demo-0_01.2s-notes.png'
  })
  expect(takeBrowserAttachmentFile(String(token))?.name).toBe('demo-0_01.2s-notes.png')
})

it('a name that is not a PNG’s is not used; the server names the image', async () => {
  const path = await saveWebClipboardImageAsTempFile({
    runtimeEnvironmentId: 'env-1',
    png,
    fileName: '../evil.sh'
  })
  expect(path).toBe('/tmp/orca-paste-1.png')
})
