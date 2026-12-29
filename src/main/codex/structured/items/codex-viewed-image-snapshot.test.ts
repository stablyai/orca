import { constrainSavedHistoryItem } from '../../history/journal-views/codex-history-saved-constraints'
import { codexImageItemBody } from './codex-image-item-translation'
import { viewedImageScope } from './codex-viewed-image-source'
import { renameSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, rm, truncate, utimes, writeFile } from 'node:fs/promises'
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

it.skipIf(process.platform === 'win32')(
  'matches macOS temp roots as Codex spelled them without treating chat state as temporary',
  ({ onTestFinished }) => {
    using _platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.stubEnv('TMPDIR', '/var/folders/ab/cd/T')
    onTestFinished(() => void vi.unstubAllEnvs())
    const scope = (file: string) => viewedImageScope('/tmp/orca', 'session-a', file)
    expect(scope('/private/tmp/shot.png')).toEqual({
      boundary: '/private/tmp',
      scope: '/private/tmp'
    })
    expect(scope('/private/var/folders/ab/cd/T/shot.png')).toEqual({
      boundary: '/private/var/folders/ab/cd/T',
      scope: '/private/var/folders/ab/cd/T'
    })
    expect(scope('/private/tmp2/shot.png')).toBeNull()
    expect(scope('/private/var/folders/ab/other/T/shot.png')).toBeNull()
    expect(scope('/private/tmp/orca/shot.png')).toBeNull()
    const other = nativeChatScratchFolderFor('/private/var/folders/ab/cd/T/state', 'session-b')
    expect(
      viewedImageScope('/var/folders/ab/cd/T/state', 'session-a', join(other, 'shot.png'))
    ).toBeNull()
  }
)
