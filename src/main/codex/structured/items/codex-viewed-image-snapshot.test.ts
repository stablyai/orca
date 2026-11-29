import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentSessionAttachmentStoreRoot } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { nativeChatScratchFolderFor } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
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
    const connection: CodexAppServerConnection = {
      pid: undefined,
      closed: false,
      request: async () => {},
      notify: () => {},
      respond: () => {},
      respondWithError: () => {},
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
    const capture = async (id: string, png: string): Promise<string> => {
      await writeFile(original, Buffer.from(png, 'base64'))
      translated.mockClear()
      notifications.handle(sessionId, 'item/completed', {
        item: { id, type: 'imageView', path: original }
      })
      notifications.handle(sessionId, 'turn/completed', { turn: { id } })
      await vi.waitFor(() => {
        expect(translated.mock.calls.map(([, , method]) => method)).toEqual([
          'item/completed',
          'turn/completed'
        ])
      })
      const params = translated.mock.calls[0]?.[3]
      const path = readString(readRecord(readRecord(params).item), 'path')
      if (!path) {
        throw new Error('Image capture did not produce a path')
      }
      return path
    }

    const first = await capture('first', RED_PNG)
    const second = await capture('second', BLUE_PNG)
    await rm(original)

    expect(first).not.toBe(second)
    expect((await store.readPreview(first)).content).toBe(RED_PNG)
    expect((await store.readPreview(second)).content).toBe(BLUE_PNG)
  } finally {
    setAgentSessionAttachmentStore(null)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
