import { constrainSavedHistoryItem } from '../../history/journal-views/codex-history-saved-constraints'
import { codexImageItemBody } from './codex-image-item-translation'
import { renameSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, realpath, rm, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentSessionAttachmentStoreRoot } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { nativeChatScratchFolderFor } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { codexAcquisitionNotificationHandler } from '../acquisition/codex-structured-acquisition-notification'
import { CodexAcquisitionWindow } from '../acquisition/codex-structured-acquisition-window'
import { createCodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import { createCodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'
import { snapshotCodexViewedImage } from './codex-viewed-image-snapshot'
import { matchesViewedImageSource, viewedImageScope } from './codex-viewed-image-source'

const RED_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const BLUE_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'

it('preserves each viewed image when a chat reuses and then removes the original filename', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-codex-viewed-image-'))
  const sessionId = 'session-a'
  const scope = nativeChatScratchFolderFor(stateDirectory, sessionId)
  const original = join(scope, 'screenshot.png')
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(stateDirectory), {
    hasSession: (id) => id === sessionId
  })
  setAgentSessionAttachmentStore(store)
  try {
    await mkdir(scope, { recursive: true })
    const pauseReading = vi.fn()
    const resumeReading = vi.fn()
    const connection: CodexAppServerConnection = {
      pid: undefined,
      closed: false,
      request: async () => {},
      notify: () => {},
      respond: () => true,
      respondWithError: () => {},
      pauseReading,
      resumeReading,
      close: async () => true
    }
    const translated = vi.fn(
      (_id: string, _session: unknown, _method: string, _params: unknown) => ({
        accepted: true as const
      })
    )
    const notifications = createCodexStructuredNotificationRetry({
      sessionFor: () => ({ connection, ended: false }),
      translate: translated
    })
    let receivedAt = 0
    const receive = codexAcquisitionNotificationHandler({
      acquisition: new CodexAcquisitionWindow(),
      sessionId,
      dispatchEchoes: createCodexDispatchEchoes(),
      primaryThreadId: () => null,
      notificationRetries: notifications,
      deliver: (_, __, event) => {
        event()
      },
      now: () => receivedAt
    })
    const capture = async (id: string, rewrite?: () => void): Promise<string | null> => {
      const { mtimeMs, ctimeMs } = await lstat(original)
      receivedAt = Math.floor(Math.max(mtimeMs, ctimeMs)) + 1
      translated.mockClear()
      receive('item/completed', {
        item: { id, type: 'imageView', path: original }
      })
      expect(pauseReading).toHaveBeenCalled()
      rewrite?.()
      receive('turn/completed', { turn: { id } })
      await vi.waitFor(() => {
        expect(translated.mock.calls.map(([, , method]) => method)).toEqual([
          'item/completed',
          'turn/completed'
        ])
      })
      const params = translated.mock.calls[0]?.[3]
      expect(resumeReading).toHaveBeenCalled()
      pauseReading.mockClear()
      resumeReading.mockClear()
      return readString(readRecord(readRecord(params).item), 'path')
    }

    await writeFile(original, Buffer.from(RED_PNG, 'base64'))
    const first = await capture('first')
    await writeFile(original, Buffer.from(BLUE_PNG, 'base64'))
    const second = await capture('second')
    if (!first || !second) {
      throw new Error('Image capture did not produce both attachment paths')
    }
    expect(basename(first)).toBe('screenshot.png')
    const observed = { id: 'first', type: 'imageView', path: original }
    const saved = {
      itemId: 'first',
      revision: 1,
      sequence: 1,
      observedAt: 0,
      body: codexImageItemBody({ ...observed, path: first })
    }
    expect(constrainSavedHistoryItem(saved, observed, 'turn-1', sessionId)?.path).toBe(first)
    expect(
      constrainSavedHistoryItem(
        saved,
        { ...observed, path: join(scope, 'other.png') },
        'turn-1',
        sessionId
      )
    ).toBeNull()
    expect(constrainSavedHistoryItem(saved, observed, 'turn-1', 'other-session')).toBeNull()
    const unavailable = { ...saved, body: codexImageItemBody({ id: 'first', type: 'imageView' }) }
    expect(
      constrainSavedHistoryItem(unavailable, observed, 'turn-1', sessionId)
    ).not.toHaveProperty('path')
    expect(await capture('same-blue')).toBe(second)

    // More views at once than are read at once.
    translated.mockClear()
    const views = Array.from({ length: 6 }, (_, index) => ({
      item: { id: `burst-${index}`, type: 'imageView', path: original }
    }))
    views.forEach((view) => receive('item/completed', view))
    await vi.waitFor(() => expect(translated).toHaveBeenCalledTimes(views.length))
    expect(
      translated.mock.calls.map(([, , , params]) => readRecord(readRecord(params).item).path)
    ).toEqual(views.map(() => second))
    const replacement = join(scope, 'replacement.png')
    await writeFile(replacement, Buffer.from(RED_PNG, 'base64'))
    const newerThanOriginal = Math.ceil((await lstat(original)).ctimeMs / 1000) + 60
    await utimes(replacement, newerThanOriginal, newerThanOriginal)
    expect(
      await capture('replaced-during-capture', () => renameSync(replacement, original))
    ).toBeNull()
    // Too large for the store, but the live file still previews.
    await truncate(original, 10 * 1024 * 1024 + 1)
    expect(await capture('oversized')).toBe(original)
    await rm(original)

    expect(first).not.toBe(second)
    expect((await store.readPreview(first)).content).toBe(RED_PNG)
    expect((await store.readPreview(second)).content).toBe(BLUE_PNG)
  } finally {
    setAgentSessionAttachmentStore(null)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

it('accepts macOS canonical /private temp aliases while still rejecting non-temp paths', () => {
  const stateDir = '/Users/demo/Library/Application Support/orca'
  const darwinVarTemp = {
    platform: 'darwin' as const,
    tempDir: '/var/folders/ab/cd/T',
    homeDir: '/Users/demo'
  }
  expect(viewedImageScope(stateDir, 'session-a', '/private/tmp/shot.png', darwinVarTemp)).toEqual({
    boundary: '/private/tmp',
    scope: '/private/tmp'
  })
  expect(viewedImageScope(stateDir, 'session-a', '/tmp/shot.png', darwinVarTemp)).toEqual({
    boundary: '/tmp',
    scope: '/tmp'
  })
  expect(
    viewedImageScope(stateDir, 'session-a', '/private/var/folders/ab/cd/T/shot.png', darwinVarTemp)
  ).toEqual({
    boundary: '/private/var/folders/ab/cd/T',
    scope: '/private/var/folders/ab/cd/T'
  })
  expect(
    viewedImageScope(stateDir, 'session-a', '/var/folders/ab/cd/T/shot.png', {
      platform: 'darwin',
      tempDir: '/private/var/folders/ab/cd/T',
      homeDir: '/Users/demo'
    })
  ).toEqual({
    boundary: '/var/folders/ab/cd/T',
    scope: '/var/folders/ab/cd/T'
  })
  expect(
    viewedImageScope(stateDir, 'session-a', '/private/tmp/custom/shot.png', {
      platform: 'darwin',
      tempDir: '/tmp/custom',
      homeDir: '/Users/demo'
    })
  ).toEqual({
    boundary: '/private/tmp/custom',
    scope: '/private/tmp/custom'
  })
  expect(
    viewedImageScope(stateDir, 'session-a', '/tmp/custom/shot.png', {
      platform: 'darwin',
      tempDir: '/private/tmp/custom',
      homeDir: '/Users/demo'
    })
  ).toEqual({
    boundary: '/tmp/custom',
    scope: '/tmp/custom'
  })

  // Non-temp paths stay rejected, including other /private paths and other sessions under a temp state dir.
  expect(viewedImageScope(stateDir, 'session-a', '/private/etc/passwd', darwinVarTemp)).toBeNull()
  expect(
    viewedImageScope(stateDir, 'session-a', '/private/var/log/system.log', darwinVarTemp)
  ).toBeNull()
  expect(
    viewedImageScope(stateDir, 'session-a', '/private/tmp2/shot.png', darwinVarTemp)
  ).toBeNull()
  expect(
    viewedImageScope(stateDir, 'session-a', '/Users/demo/project/shot.png', darwinVarTemp)
  ).toBeNull()
  expect(
    viewedImageScope(
      '/var/folders/ab/cd/T/orca-state',
      'session-a',
      join(
        nativeChatScratchFolderFor('/private/var/folders/ab/cd/T/orca-state', 'session-b'),
        'x.png'
      ),
      darwinVarTemp
    )
  ).toBeNull()

  const linuxTemp = { platform: 'linux' as const, tempDir: '/tmp', homeDir: '/home/demo' }
  expect(
    viewedImageScope('/home/demo/.config/orca', 'session-a', '/tmp/shot.png', linuxTemp)
  ).toEqual({
    boundary: '/tmp',
    scope: '/tmp'
  })
  expect(
    viewedImageScope('/home/demo/.config/orca', 'session-a', '/private/tmp/shot.png', linuxTemp)
  ).toBeNull()
})

it('snapshots canonicalized temp image paths and preserves them after temp cleanup', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-codex-viewed-image-state-'))
  const tempDirectory = await mkdtemp(join(tmpdir(), 'orca-codex-viewed-image-tmp-'))
  const sessionId = 'session-a'
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(stateDirectory), {
    hasSession: (id) => id === sessionId
  })
  setAgentSessionAttachmentStore(store)
  try {
    const canonicalTempDir = await realpath(tempDirectory)
    const canonicalImage = join(canonicalTempDir, 'shot.png')
    await writeFile(canonicalImage, Buffer.from(RED_PNG, 'base64'))
    const { mtimeMs, ctimeMs } = await lstat(canonicalImage)
    const receivedAt = Math.floor(Math.max(mtimeMs, ctimeMs)) + 1

    const result = await snapshotCodexViewedImage(
      sessionId,
      'item/completed',
      { item: { id: 'tmp-1', type: 'imageView', path: canonicalImage } },
      receivedAt
    )
    const savedPath = readString(readRecord(readRecord(result).item), 'path')
    if (!savedPath) {
      throw new Error('Expected canonicalized temp image to be snapshotted')
    }
    expect(savedPath).not.toBe(canonicalImage)
    expect(basename(savedPath)).toBe('shot.png')
    expect(matchesViewedImageSource(sessionId, savedPath, canonicalImage)).toBe(true)
    expect(matchesViewedImageSource(sessionId, savedPath, '/private/etc/shot.png')).toBe(false)
    expect(
      snapshotCodexViewedImage(
        sessionId,
        'item/completed',
        { item: { id: 'outside', type: 'imageView', path: '/private/etc/passwd' } },
        receivedAt
      )
    ).toBeNull()

    await rm(canonicalImage)
    expect((await store.readPreview(savedPath)).content).toBe(RED_PNG)
  } finally {
    setAgentSessionAttachmentStore(null)
    await rm(stateDirectory, { recursive: true, force: true })
    await rm(tempDirectory, { recursive: true, force: true })
  }
})
