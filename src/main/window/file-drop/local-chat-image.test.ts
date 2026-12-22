import { chmod, mkdir, mkdtemp, readFile, rm, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../shared/agent-session/agent-session-attachments'
import { parseAgentSessionAttachmentStorePath } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { prepareDroppedPaths } from './dropped-path-preparation'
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
})
