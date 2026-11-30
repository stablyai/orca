import { expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { fitAgentImagePath, fitAgentMessageImages } from './agent-image-fit-client'

const reader = vi.hoisted(() => ({
  consumed: vi.fn<(path: string, limit: number) => Promise<void>>(),
  stat: vi.fn(),
  decode: vi.fn<(signal: AbortSignal | undefined) => Promise<void>>()
}))
vi.mock('node:fs/promises', () => ({
  access: async () => {
    throw new Error('No prepared copy')
  },
  stat: reader.stat.mockImplementation(async (path: string) => ({
    isFile: () => true,
    size: path.startsWith('/small') ? 2 * 1024 * 1024 : 4 * 1024 * 1024
  }))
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
  getAgentSessionAttachmentStore: () => ({
    rootDir: '/copies',
    fittedImages: { find: () => undefined }
  })
}))
vi.mock('./agent-image-publication', () => ({
  publishAgentImage: async ({ path }: { path: string }) => path
}))
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', () => ({
  wslDistroForPath: (path: string) => (path.startsWith('/stopped-wsl/') ? 'fixture' : null),
  assertWslUncPathRunning: async () => {
    throw new Error('Stopped WSL')
  }
}))
vi.mock('../../worker-threads/worker-thread-request-queue', () => ({
  WorkerThreadRequestQueue: class {
    async retired() {}
    async dispatch(build: (id: number) => { id: number }, _timeout: number, signal?: AbortSignal) {
      await reader.decode(signal)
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
  const preparing = fitAgentMessageImages(body, { signal: controller.signal, sessionId: 'draft-a' })
  try {
    await stalledRead.promise
    controller.abort()
    await expect(preparing).rejects.toBe(controller.signal.reason)
    await expect(fitAgentMessageImages(body, { sessionId: 'draft-a' })).resolves.toBe(body)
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

it.each([10, 100])('cancels %i decodes and lets the successor prepare', async (count) => {
  reader.decode.mockReset()
  reader.consumed.mockReset()
  try {
    for (let index = 0; index < count; index++) {
      const started = Promise.withResolvers<AbortSignal | undefined>()
      reader.decode.mockImplementationOnce((signal) => {
        started.resolve(signal)
        return new Promise<void>((resolve) => {
          if (!signal) {
            resolve()
            return
          }
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
      })
      const controller = new AbortController()
      const result = fitAgentImagePath('/cancelled.png', controller.signal)
      const signal = await started.promise
      controller.abort()
      await expect(result).rejects.toBe(controller.signal.reason)
      expect(signal).toBe(controller.signal)
    }
    await expect(fitAgentImagePath('/successor.png')).resolves.not.toBe('/successor.png')
  } finally {
    reader.decode.mockReset()
  }
})

it.each([100, 1000])(
  'does no file I/O for %i prepared sends on a stopped distro',
  async (count) => {
    reader.stat.mockClear()
    reader.consumed.mockClear()
    const paths = Array.from({ length: count }, (_, id) => `/stopped-wsl/${id}.png`)
    await expect(Promise.all(paths.map((path) => fitAgentImagePath(path)))).resolves.toEqual(paths)
    expect(reader.stat).not.toHaveBeenCalled()
    expect(reader.consumed).not.toHaveBeenCalled()
  }
)

it.each([10, 100])(
  'does not read more sources after the message budget across %i candidates',
  async (count) => {
    reader.consumed.mockReset()
    reader.decode.mockReset()
    const budget = { remaining: 48 }
    for (let index = 0; index < count; index++) {
      await fitAgentImagePath(`/candidate-${index}.png`, undefined, undefined, budget)
    }
    expect(reader.consumed.mock.calls).toEqual([
      ['/candidate-0.png', 48],
      ['/candidate-1.png', 24]
    ])
    expect(budget.remaining).toBe(0)
  }
)
