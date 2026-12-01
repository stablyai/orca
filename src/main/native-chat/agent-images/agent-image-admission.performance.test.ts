import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import type { WorkerThreadFactory } from '../../worker-threads/worker-thread-transport'
import { fitAgentImagePath, fitAgentMessageImages } from './agent-image-fit-client'

const reader = vi.hoisted(() => ({
  consumed:
    vi.fn<(path: string, limit: number, onBytesRead?: (bytes: number) => void) => Promise<void>>(),
  probe: vi.fn(),
  stat: vi.fn(),
  spawn: vi.fn<WorkerThreadFactory>()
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
  readNodeFileWithinLimit: async (
    path: string,
    limit: number,
    options: { window?: { length: number }; onBytesRead?: (bytes: number) => void }
  ) => {
    if (options.window) {
      reader.probe(path)
    } else {
      await reader.consumed(path, limit, options.onBytesRead)
    }
    const buffer = Buffer.alloc(41)
    buffer.set([137, 80, 78, 71, 13, 10, 26, 10])
    buffer.writeUInt32BE(13, 8)
    buffer.write('IHDR', 12)
    buffer.writeUInt32BE(path.startsWith('/partial') ? 8001 : 2, 16)
    buffer.writeUInt32BE(2, 20)
    buffer.write('IDAT', 37)
    options.onBytesRead?.(buffer.length)
    return { buffer }
  }
}))
vi.mock('../agent-session-attachments/agent-session-attachment-store-registry', () => ({
  getAgentSessionAttachmentStore: () => ({
    rootDir: '/copies',
    fittedImages: { findVerified: () => undefined }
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
vi.mock('../../worker-threads/worker-thread-spawn', () => ({ spawnWorkerThread: reader.spawn }))
vi.mock('../../worker-threads/worker-thread-entry-path', () => ({
  currentWorkerEntryLayout: () => null,
  resolveWorkerThreadEntryPath: () => '/worker.js'
}))

const worker = inProcessWorker((request: { id: number }) => ({
  id: request.id,
  ok: true,
  bytes: new Uint8Array([1, 2, 3])
}))
let transport: ReturnType<WorkerThreadFactory>
reader.spawn.mockImplementation(() => {
  transport = worker.factory()
  return transport
})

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
    expect(reader.probe.mock.lastCall).toEqual(['/small.png'])
  }
)

it.each([10, 100])(
  'cancels a decode and skips source reads for %i sends during exit',
  async (count) => {
    reader.consumed.mockReset()
    const started = Promise.withResolvers<void>()
    const exiting = Promise.withResolvers<void>()
    worker.controls.hangsOn = () => {
      started.resolve()
      return true
    }
    const controller = new AbortController()
    const result = fitAgentImagePath('/cancelled.png', controller.signal)
    await started.promise
    const terminate = transport.terminate.bind(transport)
    const heldExit = vi.spyOn(transport, 'terminate').mockImplementation(async () => {
      await exiting.promise
      return terminate()
    })
    try {
      controller.abort()
      await expect(result).rejects.toBe(controller.signal.reason)
      for (let index = 0; index < count; index++) {
        const path = `/while-exiting-${index}.png`
        await expect(fitAgentImagePath(path)).resolves.toBe(path)
      }
      expect(reader.consumed).toHaveBeenCalledTimes(1)
    } finally {
      worker.controls.hangsOn = () => false
      exiting.resolve()
      await heldExit.mock.results[0]?.value
    }
    await expect(fitAgentImagePath('/successor.png')).resolves.not.toBe('/successor.png')
  }
)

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
  'charges headers and failed partial reads to the budget across %i candidates',
  async (count) => {
    reader.consumed.mockReset().mockImplementationOnce(async (_path, _limit, charge) => {
      charge?.(63)
      throw new Error('read failed after a partial result')
    })
    reader.probe.mockClear()
    const budget = { remaining: 64 + 41 + 41 + 41 }
    reader.stat.mockResolvedValueOnce({ isFile: () => true, size: 41 })
    await expect(fitAgentImagePath('/partial.png', undefined, budget)).resolves.toBe('/partial.png')
    reader.stat.mockResolvedValueOnce({ isFile: () => true, size: 41 })
    await expect(fitAgentImagePath('/small.png', undefined, budget)).resolves.toBe('/small.png')
    reader.stat.mockResolvedValueOnce({ isFile: () => true, size: 41 })
    await expect(fitAgentImagePath('/small.png', undefined, budget)).resolves.toBe('/small.png')
    for (let index = 0; index < count; index++) {
      await fitAgentImagePath(`/candidate-${index}.png`, undefined, budget)
    }
    expect(reader.consumed.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['/partial.png', 145]
    ])
    expect(reader.probe.mock.calls).toEqual([['/partial.png'], ['/small.png'], ['/small.png']])
    expect(budget.remaining).toBe(1)
  }
)

it('keeps the copy already fitted when a sibling read times out', async () => {
  const started = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  reader.consumed
    .mockImplementationOnce(async () => {})
    .mockImplementationOnce(async () => {
      started.resolve()
      await resume.promise
    })
  const deadline = new AbortController()
  const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [
      { type: 'image-ref', path: '/ready-before-timeout.png' },
      { type: 'image-ref', path: '/held-timeout.png' }
    ]
  }
  const fitting = fitAgentMessageImages(body, { sessionId: 'timeout-chat' })
  try {
    await started.promise
    deadline.abort()
    const prepared = await fitting
    expect(prepared.blocks[0]).toMatchObject({
      path: expect.stringContaining(join('copies', 'fitted-'))
    })
    expect(prepared.blocks[1]).toBe(body.blocks[1])
    await expect(fitAgentMessageImages(body, { sessionId: 'timeout-chat' })).resolves.toBe(body)
  } finally {
    resume.resolve()
    timer.mockRestore()
  }
})

it('stops spawning and reading after repeated synchronous worker failures', async () => {
  const started = Promise.withResolvers<void>()
  worker.controls.hangsOn = () => {
    started.resolve()
    return true
  }
  const controller = new AbortController()
  const pending = fitAgentImagePath('/before-spawn-failures.png', controller.signal)
  await started.promise
  const terminate = vi.spyOn(transport, 'terminate')
  controller.abort()
  await expect(pending).rejects.toBe(controller.signal.reason)
  await terminate.mock.results[0]?.value
  worker.controls.hangsOn = () => false
  reader.spawn.mockClear().mockImplementation(() => {
    throw new Error('worker constructor failed')
  })
  reader.consumed.mockClear()
  for (const count of [100, 1000]) {
    for (let index = 0; index < count; index++) {
      const path = `/unavailable-${index}.png`
      await expect(fitAgentImagePath(path)).resolves.toBe(path)
    }
    expect(reader.spawn).toHaveBeenCalledTimes(3)
    expect(reader.consumed).toHaveBeenCalledTimes(3)
  }
  const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 30_000)
  try {
    reader.spawn.mockImplementation(worker.factory)
    await expect(fitAgentImagePath('/after-cooldown.png')).resolves.not.toBe('/after-cooldown.png')
    expect(reader.spawn).toHaveBeenCalledTimes(4)
  } finally {
    clock.mockRestore()
  }
})
