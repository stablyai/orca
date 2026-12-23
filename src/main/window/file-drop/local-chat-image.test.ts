import { chmod, mkdir, mkdtemp, readFile, rm, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../shared/agent-session/agent-session-attachments'
import { parseAgentSessionAttachmentStorePath } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { MAX_PENDING_DRAG_TEMP_COPIES, prepareDroppedPaths } from './dropped-path-preparation'
import { storeLocalChatImage } from './local-chat-image'

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

describe('storeLocalChatImage', () => {
  it('keeps a claimable chat image after the source application deletes its temporary file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-image-'))
    try {
      const source = join(dir, '截图.png')
      await writeFile(source, ONE_PIXEL_PNG)
      testState.dir = dir
      const store = createStore()
      const attachments = new AgentSessionAttachmentStore(join(dir, 'agent-session-attachments'), {
        hasSession: () => true
      })
      const saved = await storeLocalChatImage(
        source,
        store,
        async () => attachments,
        new AbortController().signal
      )
      await unlink(source)

      expect(saved.ok).toBe(true)
      if (!saved.ok) {
        return
      }
      expect(parseAgentSessionAttachmentStorePath(attachments.rootDir, saved.path)?.name).toBe(
        '截图.png'
      )
      const savedBytes = await readFile(saved.path)
      expect(savedBytes).toHaveLength(ONE_PIXEL_PNG.length)
      expect(savedBytes.equals(ONE_PIXEL_PNG)).toBe(true)

      // Re-checking a path already in the store returns it without duplicating.
      const reused = await storeLocalChatImage(
        saved.path,
        store,
        async () => attachments,
        new AbortController().signal
      )
      expect(reused).toEqual({ ok: true, path: saved.path })
    } finally {
      await closeTestStores()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('returns structured refusal and failure reasons in one check-and-store pass', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-image-refusals-'))
    const locked = join(dir, 'locked.png')
    try {
      const missing = join(dir, 'missing.png')
      const oversized = join(dir, 'huge.png')
      const spoofed = join(dir, 'spoofed.png')
      const dirNamedPng = join(dir, 'folder.png')

      await writeFile(oversized, ONE_PIXEL_PNG)
      await truncate(oversized, AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1)
      await writeFile(spoofed, 'not actually a png')
      await mkdir(dirNamedPng)
      await writeFile(locked, ONE_PIXEL_PNG)
      if (process.platform !== 'win32') {
        await chmod(locked, 0o000)
      }

      testState.dir = dir
      const store = createStore()
      const attachments = new AgentSessionAttachmentStore(join(dir, 'agent-session-attachments'), {
        hasSession: () => true
      })
      const signal = new AbortController().signal

      expect(await storeLocalChatImage(missing, store, async () => attachments, signal)).toEqual({
        ok: false,
        reason: 'missing'
      })
      expect(await storeLocalChatImage(oversized, store, async () => attachments, signal)).toEqual({
        ok: false,
        reason: 'over-limit'
      })
      expect(await storeLocalChatImage(spoofed, store, async () => attachments, signal)).toEqual({
        ok: false,
        reason: 'failed'
      })
      expect(
        await storeLocalChatImage(dirNamedPng, store, async () => attachments, signal)
      ).toEqual({
        ok: false,
        reason: 'failed'
      })
      if (process.platform !== 'win32') {
        expect(await storeLocalChatImage(locked, store, async () => attachments, signal)).toEqual({
          ok: false,
          reason: 'permission-denied'
        })
      }
    } finally {
      if (process.platform !== 'win32') {
        await chmod(locked, 0o600).catch(() => undefined)
      }
      await closeTestStores()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('marks verified drag-temp images stored during drop preparation so intake skips re-checking them', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-drop-prep-'))
    try {
      const sourceTempRoot = join(dir, 'darwin-temp')
      const tempDir = join(sourceTempRoot, 'TemporaryItems', 'NSIRD_screencaptureui_1')
      await mkdir(tempDir, { recursive: true })
      const validPng = join(tempDir, 'shot.png')
      const spoofedPng = join(tempDir, 'fake.png')
      await writeFile(validPng, ONE_PIXEL_PNG)
      await writeFile(spoofedPng, 'not a png')

      const attachments = new AgentSessionAttachmentStore(join(dir, 'agent-session-attachments'), {
        hasSession: () => true
      })
      const prepared = await prepareDroppedPaths(
        { consumer: 'local-chat', paths: [validPng, spoofedPng] },
        {
          platform: 'darwin',
          sourceTempRoot,
          copyRoot: join(dir, 'orca-drops')
        },
        new AbortController().signal,
        async () => attachments
      )

      expect(prepared.failures).toEqual([])
      expect(prepared.paths).toHaveLength(2)
      expect(prepared.storedChatImagePaths).toEqual([prepared.paths[0]])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('queues overlapping valid copies beyond the concurrency cap without refusing them or leaking slots', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-image-queue-'))
    try {
      const sources = await Promise.all(
        Array.from({ length: MAX_PENDING_DRAG_TEMP_COPIES + 4 }, async (_, index) => {
          const source = join(dir, `img-${index}.png`)
          await writeFile(source, ONE_PIXEL_PNG)
          return source
        })
      )
      testState.dir = dir
      const store = createStore()
      const attachments = new AgentSessionAttachmentStore(join(dir, 'agent-session-attachments'), {
        hasSession: () => true
      })

      const createGate = (target: number) => {
        let active = 0
        let maxActive = 0
        let entered = 0
        let closed = true
        const reached = Promise.withResolvers<void>()
        const wait = Promise.withResolvers<void>()
        return {
          reached: reached.promise,
          open: () => {
            closed = false
            wait.resolve()
          },
          maxActive: () => maxActive,
          entered: () => entered,
          getAttachments:
            (fail = false) =>
            async () => {
              active += 1
              maxActive = Math.max(maxActive, active)
              entered += 1
              if (entered === target) {
                reached.resolve()
              }
              try {
                if (closed) {
                  await wait.promise
                }
                if (fail) {
                  throw new Error('attachment store unavailable')
                }
                return attachments
              } finally {
                active -= 1
              }
            }
        }
      }

      const firstGate = createGate(MAX_PENDING_DRAG_TEMP_COPIES)
      const verifyGate = createGate(MAX_PENDING_DRAG_TEMP_COPIES)
      const signal = new AbortController().signal
      const floodAbort = new AbortController()
      const cleanupAbort = new AbortController()
      const tracked: Promise<unknown>[] = []
      const getAttachments = async () => attachments

      try {
        // Same-tick abort right after acquiring a free slot rejects with the renderer's reason and returns the slot.
        const sameTickAbort = new AbortController()
        const sameTickReason = new Error('aborted on acquire tick')
        const sameTickCall = storeLocalChatImage(
          sources[0],
          store,
          getAttachments,
          sameTickAbort.signal
        )
        sameTickAbort.abort(sameTickReason)
        await expect(sameTickCall).rejects.toBe(sameTickReason)

        // Simulate 3 overlapping batches of 4 (12 concurrent calls > 8 active slots), with one failing active copy.
        const batchCalls = sources.map((source, index) =>
          storeLocalChatImage(source, store, firstGate.getAttachments(index === 0), signal)
        )
        tracked.push(...batchCalls)
        await firstGate.reached
        expect(firstGate.entered()).toBe(MAX_PENDING_DRAG_TEMP_COPIES)
        expect(firstGate.maxActive()).toBe(MAX_PENDING_DRAG_TEMP_COPIES)

        // Aborting or timing out while queued leaves the queue promptly without deadlocking later waiters.
        const abortedRenderer = new AbortController()
        const abortedReason = new Error('renderer closed while queued')
        const abortedCall = storeLocalChatImage(
          sources[0],
          store,
          getAttachments,
          abortedRenderer.signal
        )
        abortedRenderer.abort(abortedReason)
        await expect(abortedCall).rejects.toBe(abortedReason)

        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          const timedOutCall = storeLocalChatImage(sources[0], store, getAttachments, signal, 20)
          vi.advanceTimersByTime(20)
          expect(await timedOutCall).toEqual({ ok: false, reason: 'failed' })
        } finally {
          vi.useRealTimers()
        }

        // Overflowing the bounded wait queue (64 total queued, 4 already waiting) fails fast.
        const queuedWaiters = Array.from({ length: 60 }, () =>
          storeLocalChatImage(sources[0], store, getAttachments, floodAbort.signal)
        )
        const overflowCall = storeLocalChatImage(
          sources[0],
          store,
          getAttachments,
          cleanupAbort.signal
        )
        tracked.push(...queuedWaiters, overflowCall)
        expect(await overflowCall).toEqual({ ok: false, reason: 'failed' })
        floodAbort.abort(new Error('cancel flood'))
        await Promise.allSettled(queuedWaiters)

        firstGate.open()
        const results = await Promise.all(batchCalls)
        expect(results[0]).toEqual({ ok: false, reason: 'failed' })
        for (const result of results.slice(1)) {
          expect(result.ok).toBe(true)
          if (result.ok) {
            const savedBytes = await readFile(result.path)
            expect(savedBytes).toHaveLength(ONE_PIXEL_PNG.length)
            expect(savedBytes.equals(ONE_PIXEL_PNG)).toBe(true)
          }
        }
        expect(firstGate.maxActive()).toBe(MAX_PENDING_DRAG_TEMP_COPIES)

        // Prove all 8 slots were returned by saturating every slot simultaneously after drain.
        const verifyCalls = sources
          .slice(0, MAX_PENDING_DRAG_TEMP_COPIES)
          .map((source) => storeLocalChatImage(source, store, verifyGate.getAttachments(), signal))
        tracked.push(...verifyCalls)
        await verifyGate.reached
        expect(verifyGate.maxActive()).toBe(MAX_PENDING_DRAG_TEMP_COPIES)
        verifyGate.open()
        expect((await Promise.all(verifyCalls)).every((result) => result.ok)).toBe(true)
      } finally {
        vi.useRealTimers()
        firstGate.open()
        verifyGate.open()
        floodAbort.abort(new Error('cleanup'))
        cleanupAbort.abort(new Error('cleanup'))
        await Promise.allSettled(tracked)
      }
    } finally {
      await closeTestStores()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
