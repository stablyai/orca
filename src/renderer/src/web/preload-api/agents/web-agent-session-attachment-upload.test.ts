import { afterEach, expect, it, vi } from 'vitest'
import {
  holdBrowserAttachmentFiles,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import { uploadBrowserFilesToWebAgentSessionAttachments } from './web-agent-session-attachment-upload'

const host = vi.hoisted(() => ({ appendFails: '' }))

vi.mock('../../runtime/client/web-runtime-session', () => ({
  resolveEnvironment: () => ({ id: 'paired', createdAt: 1 })
}))

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callEnvironmentEnvelope: async (_environment: string, method: string) => {
    const meta = { _meta: { runtimeId: 'paired-runtime' } }
    if (method === 'agentSessionAttachment.uploadAppend' && host.appendFails) {
      return { ok: false, error: { code: 'internal', message: host.appendFails }, ...meta }
    }
    const result =
      method === 'agentSessionAttachment.uploadStart'
        ? { uploadId: 'upload-1' }
        : method === 'agentSessionAttachment.uploadCommit'
          ? { path: '/paired/attachments/stored.png' }
          : {}
    return { ok: true, result, ...meta }
  }
}))

const target = {
  environmentId: 'paired',
  sessionId: 'chat',
  expectedEnvironmentRuntimeId: 'paired-runtime'
}

afterEach(() => {
  host.appendFails = ''
})

/** A picked File whose bytes the browser refuses (changed on disk), with an error message like a host's. */
function unreadableFile(name: string): File {
  const file = new File(['bytes'], name)
  Object.defineProperty(file, 'slice', {
    value: () => ({ arrayBuffer: () => Promise.reject(new TypeError('boom')) })
  })
  return file
}

it('types a failed browser read by where it failed, never by its message, and keeps host failure text', async () => {
  const [unreadable, healthy] = holdBrowserAttachmentFiles([
    unreadableFile('changed.png'),
    new File(['bytes'], 'healthy.png')
  ])
  const missing = 'orca-browser-file:released/gone.pdf'
  try {
    const read = await uploadBrowserFilesToWebAgentSessionAttachments({
      ...target,
      paths: [unreadable, missing, healthy]
    })
    expect(read.failed).toEqual([
      { sourcePath: unreadable, reason: '', kind: 'unreadable' },
      { sourcePath: missing, reason: '', kind: 'unreadable' }
    ])
    expect(read.uploaded).toEqual([{ sourcePath: healthy, path: '/paired/attachments/stored.png' }])

    // The same words from the host are a host failure: its reason stays and it is not "unreadable".
    host.appendFails = 'boom'
    const hostFailed = await uploadBrowserFilesToWebAgentSessionAttachments({
      ...target,
      paths: [healthy]
    })
    expect(hostFailed.failed).toEqual([{ sourcePath: healthy, reason: 'boom' }])
  } finally {
    releaseBrowserAttachmentFiles([unreadable, healthy])
  }
})
