import { expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { fitAgentImagePath, fitAgentMessageImages } from './agent-image-fit-client'

const reader = vi.hoisted(() => ({
  consumed: vi.fn<(path: string, limit: number) => Promise<void>>()
}))
vi.mock('node:fs/promises', () => ({
  access: async () => {
    throw new Error('No prepared copy')
  },
  stat: async (path: string) => ({
    isFile: () => true,
    size: path.startsWith('/small') ? 2 * 1024 * 1024 : 4 * 1024 * 1024
  })
}))
vi.mock('../../../shared/file-content/node-bounded-file-reader', () => ({
  readNodeFileWithinLimit: async (path: string, limit: number) => {
    await reader.consumed(path, limit)
    const buffer = Buffer.alloc(24)
    buffer.set([137, 80, 78, 71, 13, 10, 26, 10])
    buffer.writeUInt32BE(13, 8)
    buffer.write('IHDR', 12)
    buffer.writeUInt32BE(2, 16)
    buffer.writeUInt32BE(2, 20)
    return { buffer }
  }
}))
vi.mock('../agent-session-attachments/agent-session-attachment-store-registry', () => ({
  getAgentSessionAttachmentStore: () => ({ rootDir: '/copies', preparedImage: () => undefined })
}))
vi.mock('./agent-image-publication', () => ({
  publishAgentImage: async ({ path }: { path: string }) => path
}))
vi.mock('../../worker-threads/worker-thread-request-queue', () => ({
  WorkerThreadRequestQueue: class {
    async retired() {}
    async dispatch(build: (id: number) => { id: number }) {
      return { id: build(1).id, ok: true, bytes: new Uint8Array([1, 2, 3]) }
    }
  }
}))

it.each([100, 1000])('a draft uses one slot while %i other sends can fit', async (count) => {
  const stalledRead = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  reader.consumed.mockReset().mockImplementation(async (path) => {
    if (path.startsWith('/stalled')) {
      stalledRead.resolve()
      await resume.promise
    }
  })
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [
      { type: 'image-ref', path: '/stalled.png' },
      { type: 'image-ref', path: '/stalled-sibling.png' }
    ]
  }
  const controller = new AbortController()
  const preparing = fitAgentMessageImages(body, controller.signal, undefined, undefined, 'draft-a')
  try {
    await stalledRead.promise
    controller.abort()
    await expect(preparing).rejects.toBe(controller.signal.reason)
    await expect(
      fitAgentMessageImages(body, undefined, undefined, undefined, 'draft-a')
    ).resolves.toBe(body)
    for (let index = 0; index < count; index++) {
      await expect(fitAgentImagePath('/healthy.png')).resolves.not.toBe('/healthy.png')
    }
    expect(reader.consumed.mock.calls.map(([path]) => path)).not.toContain('/stalled-sibling.png')
  } finally {
    resume.resolve()
  }
})

it.each([100, 1000])(
  'passes originals through while both buffers hold slow sources (%i sends)',
  async (count) => {
    const read = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    reader.consumed.mockReset().mockImplementation(async () => {
      if (reader.consumed.mock.calls.length === 2) {
        read.resolve()
      }
      await resume.promise
    })
    const controller = new AbortController()
    const blocked = [1, 2].map((id) =>
      fitAgentImagePath(`/stalled-${id}.png`, controller.signal).catch(() => 'cancelled')
    )
    try {
      await read.promise
      const paths = Array.from({ length: count }, (_, id) => `/healthy-${id}.png`)
      await expect(Promise.all(paths.map((path) => fitAgentImagePath(path)))).resolves.toEqual(
        paths
      )
      expect(reader.consumed).toHaveBeenCalledTimes(2)
    } finally {
      controller.abort()
      resume.resolve()
      await Promise.all(blocked)
    }
    await expect(fitAgentImagePath('/small.png')).resolves.toBe('/small.png')
    expect(reader.consumed.mock.lastCall).toEqual(['/small.png', 65536])
  }
)
