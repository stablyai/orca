import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StoreLocalChatImageResult } from '../../../../../../shared/file-import/native-file-drop-preparation'
import { countIo } from '../../../../../../shared/testing/operation-count.test-support'
import { clearIntakeRefusals, getIntakeRefusals } from '../uploads/native-chat-upload-refusal-copy'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'

const LOCAL_CHAT_OWNER = {
  kind: 'local' as const,
  structuredSessionId: 'session-perf'
}
const SCOPE = 'local-chat-image-perf-scope'

afterEach(() => {
  clearIntakeRefusals(SCOPE)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// Guards STA-32813 (regression from #76867): local chat images must make one check-and-store IPC
// call per image with bounded concurrency, and zero IPC calls for images already stored on drop.
describe('local chat image attachment intake performance contract', () => {
  it('uses one IPC call for 1 image, 20 bounded-parallel calls for 20 images, and zero for already-stored images', async () => {
    const io = countIo()
    try {
      const storePath = (filePath: string) =>
        `/store/agent-session-attachments/11111111-1111-1111-1111-111111111111/${filePath.split('/').pop()}`

      const runOne = async () => {
        const fsApi = {
          stat: async () => ({ size: 128, isDirectory: false, mtime: 0, mode: 0o644 }),
          storeLocalChatImage: async (filePath: string): Promise<StoreLocalChatImageResult> => ({
            ok: true,
            path: storePath(filePath)
          })
        }
        io.spy('rpc', fsApi, 'stat', 'storeLocalChatImage')
        vi.stubGlobal('window', { api: { fs: fsApi } })
        const attached: string[] = []
        const before = io.read()
        await attachNativeChatLocalAttachmentPaths({
          reserved: [{ path: '/tmp/shot-0.png', chipId: 'chip-0' }],
          owner: LOCAL_CHAT_OWNER,
          draftScopeKey: SCOPE,
          chips: {
            begin: () => null,
            resolve: () => true,
            drop: () => true,
            attachReferences: () => true
          },
          claimedPaths: new Set(),
          isAbandoned: () => false,
          ownerStillCurrent: () => true,
          attachResolvedPaths: (paths) => attached.push(...paths),
          setNotice: vi.fn()
        })
        return { delta: io.delta(before), attached }
      }

      const one = await runOne()
      expect(one.delta.rpc).toBe(1)
      expect(one.attached).toEqual([storePath('/tmp/shot-0.png')])

      // 20 images: bounded concurrency of 4, flushing each wave in reverse order on a microtask
      // so regressions to concurrency 1 fail immediately instead of hanging.
      let inFlight = 0
      let maxInFlight = 0
      const pendingResolvers: (() => void)[] = []
      let flushScheduled = false
      const scheduleFlush = () => {
        if (flushScheduled) {
          return
        }
        flushScheduled = true
        queueMicrotask(() => {
          flushScheduled = false
          const wave = pendingResolvers.splice(0).toReversed()
          wave.forEach((done) => done())
        })
      }
      const batchFsApi = {
        stat: async () => ({ size: 128, isDirectory: false, mtime: 0, mode: 0o644 }),
        storeLocalChatImage: async (filePath: string): Promise<StoreLocalChatImageResult> => {
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          await new Promise<void>((resolve) => {
            pendingResolvers.push(() => {
              inFlight -= 1
              resolve()
            })
            scheduleFlush()
          })
          return { ok: true, path: storePath(filePath) }
        }
      }
      io.spy('rpc', batchFsApi, 'stat', 'storeLocalChatImage')
      vi.stubGlobal('window', { api: { fs: batchFsApi } })
      const attached20: string[] = []
      const before20 = io.read()
      await attachNativeChatLocalAttachmentPaths({
        reserved: Array.from({ length: 20 }, (_, i) => ({
          path: `/tmp/batch-${i}.png`,
          chipId: `chip-${i}`
        })),
        owner: LOCAL_CHAT_OWNER,
        draftScopeKey: SCOPE,
        chips: {
          begin: () => null,
          resolve: () => true,
          drop: () => true,
          attachReferences: () => true
        },
        claimedPaths: new Set(),
        isAbandoned: () => false,
        ownerStillCurrent: () => true,
        attachResolvedPaths: (paths) => attached20.push(...paths),
        setNotice: vi.fn()
      })
      expect(io.delta(before20).rpc).toBe(20)
      expect(maxInFlight).toBe(4)
      expect(attached20).toEqual(
        Array.from({ length: 20 }, (_, i) => storePath(`/tmp/batch-${i}.png`))
      )

      // Already-stored image from drop preparation: 0 IPC calls.
      const preStoredPath = storePath('/tmp/dropped-shot.png')
      const preStoredFsApi = {
        stat: async () => ({ size: 128, isDirectory: false, mtime: 0, mode: 0o644 }),
        storeLocalChatImage: async (filePath: string): Promise<StoreLocalChatImageResult> => ({
          ok: true,
          path: filePath
        })
      }
      io.spy('rpc', preStoredFsApi, 'stat', 'storeLocalChatImage')
      vi.stubGlobal('window', { api: { fs: preStoredFsApi } })
      const attachedPreStored: string[] = []
      const beforePreStored = io.read()
      await attachNativeChatLocalAttachmentPaths({
        reserved: [{ path: preStoredPath, chipId: 'chip-pre' }],
        owner: LOCAL_CHAT_OWNER,
        draftScopeKey: SCOPE,
        chips: {
          begin: () => null,
          resolve: () => true,
          drop: () => true,
          attachReferences: () => true
        },
        claimedPaths: new Set(),
        alreadyStoredChatImagePaths: new Set([preStoredPath]),
        isAbandoned: () => false,
        ownerStillCurrent: () => true,
        attachResolvedPaths: (paths) => attachedPreStored.push(...paths),
        setNotice: vi.fn()
      })
      expect(io.delta(beforePreStored).rpc).toBe(0)
      expect(attachedPreStored).toEqual([preStoredPath])

      // Refused and failed local images still take 1 IPC call each and preserve refusal kinds.
      const refusalFsApi = {
        stat: async () => ({ size: 128, isDirectory: false, mtime: 0, mode: 0o644 }),
        storeLocalChatImage: async (filePath: string): Promise<StoreLocalChatImageResult> => {
          if (filePath.endsWith('missing.png')) {
            return { ok: false, reason: 'missing' }
          }
          if (filePath.endsWith('huge.png')) {
            return { ok: false, reason: 'over-limit' }
          }
          if (filePath.endsWith('locked.png')) {
            return { ok: false, reason: 'permission-denied' }
          }
          return { ok: false, reason: 'failed' }
        }
      }
      io.spy('rpc', refusalFsApi, 'stat', 'storeLocalChatImage')
      vi.stubGlobal('window', { api: { fs: refusalFsApi } })
      const beforeRefusal = io.read()
      await attachNativeChatLocalAttachmentPaths({
        reserved: [
          { path: '/tmp/missing.png', chipId: 'r1' },
          { path: '/tmp/huge.png', chipId: 'r2' },
          { path: '/tmp/locked.png', chipId: 'r3' },
          { path: '/tmp/corrupt.png', chipId: 'r4' }
        ],
        owner: LOCAL_CHAT_OWNER,
        draftScopeKey: SCOPE,
        chips: {
          begin: () => null,
          resolve: () => true,
          drop: () => true,
          attachReferences: () => true
        },
        claimedPaths: new Set(),
        isAbandoned: () => false,
        ownerStillCurrent: () => true,
        attachResolvedPaths: vi.fn(),
        setNotice: vi.fn()
      })
      expect(io.delta(beforeRefusal).rpc).toBe(4)
      expect(getIntakeRefusals(SCOPE).map(({ id: _id, ...rest }) => rest)).toEqual([
        { kind: 'missing', name: 'missing.png' },
        { kind: 'over-limit', name: 'huge.png', maxBytes: 50 * 1024 * 1024 },
        { kind: 'permission-denied', name: 'locked.png' }
      ])
    } finally {
      io.restore()
    }
  })
})
