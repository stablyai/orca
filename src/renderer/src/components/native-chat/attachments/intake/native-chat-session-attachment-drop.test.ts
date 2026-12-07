import { describe, expect, it, vi } from 'vitest'

const uploads = vi.hoisted(() => ({
  prepare: vi.fn(),
  uploadPaths: vi.fn()
}))

vi.mock('../uploads/native-chat-session-attachment-upload', () => ({
  prepareNativeChatSessionAttachmentUpload: uploads.prepare,
  uploadNativeChatSessionAttachmentPaths: uploads.uploadPaths
}))

import { attachNativeChatSessionAttachmentPaths } from './native-chat-session-attachment-drop'

describe('attachNativeChatSessionAttachmentPaths duplicate sourcePath handling', () => {
  it('resolves duplicate dropped source paths to each distinct stored path in order', async () => {
    uploads.prepare.mockResolvedValue({
      ok: true,
      target: {
        environmentId: 'env-1',
        sessionId: 'chat-1',
        expectedEnvironmentRuntimeId: 'rt-1',
        pipelined: true
      }
    })
    uploads.uploadPaths.mockResolvedValue({
      uploaded: [
        { sourcePath: '/tmp/shot.png', path: '/srv/attachments/u-1/shot.png' },
        { sourcePath: '/tmp/shot.png', path: '/srv/attachments/u-2/shot.png' }
      ],
      skipped: [],
      failed: []
    })

    const resolved: { id: string; path: string }[] = []
    const dropped: string[] = []
    await attachNativeChatSessionAttachmentPaths({
      pending: [
        { path: '/tmp/shot.png', chipId: 'chip-1' },
        { path: '/tmp/shot.png', chipId: 'chip-2' }
      ],
      owner: {
        kind: 'runtime-session',
        environmentId: 'env-1',
        sessionId: 'chat-1',
        pairingRevision: 1
      },
      chips: {
        begin: () => null,
        resolve: (id, path) => {
          resolved.push({ id, path })
          return true
        },
        drop: (id) => {
          dropped.push(id)
          return true
        },
        attachReferences: () => true
      },
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      setNotice: () => {}
    })

    expect(dropped).toEqual([])
    expect(resolved).toEqual([
      { id: 'chip-1', path: '/srv/attachments/u-1/shot.png' },
      { id: 'chip-2', path: '/srv/attachments/u-2/shot.png' }
    ])
  })

  it('keeps duplicate occurrence identity when the first upload fails or is removed mid-upload', async () => {
    uploads.prepare.mockResolvedValue({
      ok: true,
      target: {
        environmentId: 'env-1',
        sessionId: 'chat-1',
        expectedEnvironmentRuntimeId: 'rt-1',
        pipelined: true
      }
    })
    uploads.uploadPaths.mockResolvedValue({
      uploaded: [
        { sourcePath: '/tmp/shot.png', path: '/srv/attachments/u-2/shot.png', inputIndex: 1 }
      ],
      skipped: [],
      failed: [{ sourcePath: '/tmp/shot.png', reason: 'read error', inputIndex: 0 }]
    })

    const resolved: { id: string; path: string }[] = []
    const dropped: string[] = []
    const notices: (string | null)[] = []
    await attachNativeChatSessionAttachmentPaths({
      pending: [
        { path: '/tmp/shot.png', chipId: 'chip-1' },
        { path: '/tmp/shot.png', chipId: 'chip-2' }
      ],
      owner: {
        kind: 'runtime-session',
        environmentId: 'env-1',
        sessionId: 'chat-1',
        pairingRevision: 1
      },
      chips: {
        begin: () => null,
        resolve: (id, path) => {
          // Simulate chip-1 already removed by the user during upload; chip-2 is still live.
          if (id === 'chip-1') {
            return false
          }
          resolved.push({ id, path })
          return true
        },
        drop: (id) => {
          dropped.push(id)
          return id !== 'chip-1'
        },
        attachReferences: () => true
      },
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      setNotice: (notice) => notices.push(notice)
    })

    expect(dropped).toEqual(['chip-1'])
    expect(resolved).toEqual([{ id: 'chip-2', path: '/srv/attachments/u-2/shot.png' }])
    expect(notices).toEqual([])
  })
})
