import { expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { fitAgentImagePath, fitAgentMessageImages } from './agent-image-fit-client'

const reader = vi.hoisted(() => ({
  consumed: vi.fn<(path: string) => Promise<void>>()
}))
vi.mock('node:fs/promises', () => ({
  stat: async (path: string) => ({
    isFile: () => true,
    size: path === '/healthy.png' ? 24 : 4 * 1024 * 1024
  })
}))
vi.mock('../../../shared/file-content/node-bounded-file-reader', () => ({
  readNodeFileWithinLimit: async (path: string) => {
    await reader.consumed(path)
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
  getAgentSessionAttachmentStore: () => ({ rootDir: '/copies' })
}))

it.each([100, 1000])('one blocked read leaves a sibling and %i other sends free', async (count) => {
  const stalledRead = Promise.withResolvers<void>()
  const siblingRead = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  reader.consumed.mockImplementation(async (path) => {
    if (path === '/stalled.png') {
      stalledRead.resolve()
      await resume.promise
    } else {
      siblingRead.resolve()
    }
  })
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [
      { type: 'image-ref', path: '/stalled.png' },
      { type: 'image-ref', path: '/healthy.png' }
    ]
  }
  const controller = new AbortController()
  const preparing = fitAgentMessageImages(body, controller.signal)
  try {
    await stalledRead.promise
    await siblingRead.promise
    for (let index = 0; index < count; index++) {
      await expect(fitAgentImagePath('/healthy.png')).resolves.toBe('/healthy.png')
    }
    controller.abort()
    await expect(preparing).rejects.toBe(controller.signal.reason)
  } finally {
    resume.resolve()
  }
})

it.each([100, 1000])('bounds full buffers across %i attempted preparations', async (count) => {
  const read = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  reader.consumed.mockReset().mockImplementation(async () => {
    if (reader.consumed.mock.calls.length === 2) {
      read.resolve()
    }
    await resume.promise
  })
  const controllers = Array.from({ length: count }, () => new AbortController())
  const results = controllers.map((controller) =>
    fitAgentImagePath('/stalled.png', controller.signal).catch(() => 'refused')
  )
  try {
    await read.promise
    controllers.forEach((controller) => controller.abort())
  } finally {
    resume.resolve()
  }
  await Promise.all(results)
  expect(reader.consumed).toHaveBeenCalledTimes(2)
  await expect(fitAgentImagePath('/healthy.png')).resolves.toBe('/healthy.png')
})
