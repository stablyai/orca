import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_ATTACHMENTS_DIR_NAME,
  isCommittedAgentSessionAttachmentPath
} from '../../shared/agent-session/agent-session-attachments'
import type { Bot } from '../../shared/bot-types'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { handleLarkReadDownload } from './lark-action-read-download'

const BOT: Bot = {
  id: 'bot-1',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'ws-1',
  chatSessionId: 'chat-1',
  agent: 'claude',
  avatar: 'mascot:K1',
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

describe('lark read --download attachment-store and fail-closed invariants', () => {
  afterEach(() => {
    setAgentSessionAttachmentStore(null)
  })

  it('fails closed when Lark omits chat_id on getMessage and refuses when the attachment store is absent', async () => {
    const downloadMessageResource = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only implements getMessage and downloadMessageResource.
    const noChatClient = {
      getMessage: vi.fn(async () => [
        {
          messageId: 'om_no_chat',
          msgType: 'image',
          senderId: 'ou_owner',
          senderType: 'user',
          bodyContent: JSON.stringify({ image_key: 'img_1' })
        }
      ]),
      downloadMessageResource
    } as never

    const noChat = await handleLarkReadDownload(
      noChatClient,
      'ou_owner',
      { kind: 'message', appId: 'cli_1', chatId: 'oc_group_1', messageId: 'om_no_chat' },
      'oc_group_1',
      'img_1',
      { bot: BOT, runtime: {}, wakingTarget: null }
    )
    expect(noChat).toMatchObject({ ok: false, refusal: 'not_found' })
    expect(downloadMessageResource).not.toHaveBeenCalled()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only implements getMessage and downloadMessageResource.
    const validClient = {
      getMessage: vi.fn(async () => [
        {
          messageId: 'om_ok',
          chatId: 'oc_group_1',
          msgType: 'file',
          senderId: 'ou_owner',
          senderType: 'user',
          bodyContent: JSON.stringify({ file_key: 'file_1', file_name: 'report.bin' })
        }
      ]),
      downloadMessageResource
    } as never

    const noStore = await handleLarkReadDownload(
      validClient,
      'ou_owner',
      { kind: 'message', appId: 'cli_1', chatId: 'oc_group_1', messageId: 'om_ok' },
      'oc_group_1',
      'file_1',
      { bot: BOT, runtime: {}, wakingTarget: null }
    )
    expect(noStore).toMatchObject({ ok: false, refusal: 'unavailable' })
    expect(downloadMessageResource).not.toHaveBeenCalled()
  })

  it('downloads a file over 1 MB intact through the attachment store', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lark-dl-big-'))
    try {
      const storeDir = join(root, AGENT_SESSION_ATTACHMENTS_DIR_NAME)
      setAgentSessionAttachmentStore(
        new AgentSessionAttachmentStore(storeDir, { hasSession: () => true })
      )
      const largeBytes = Buffer.alloc(1_250_000, 0x5a)
      largeBytes[0] = 0x25
      largeBytes[largeBytes.byteLength - 1] = 0x7e
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only implements getMessage and downloadMessageResource.
      const client = {
        getMessage: vi.fn(async () => [
          {
            messageId: 'om_big',
            chatId: 'oc_group_1',
            msgType: 'file',
            senderId: 'ou_owner',
            senderType: 'user',
            bodyContent: JSON.stringify({ file_key: 'file_big', file_name: 'bundle.bin' })
          }
        ]),
        downloadMessageResource: vi.fn(async () => ({
          bytes: largeBytes,
          contentType: 'application/octet-stream'
        }))
      } as never

      const res = await handleLarkReadDownload(
        client,
        'ou_owner',
        { kind: 'message', appId: 'cli_1', chatId: 'oc_group_1', messageId: 'om_big' },
        'oc_group_1',
        'file_big',
        { bot: BOT, runtime: {}, wakingTarget: null }
      )
      expect(res.ok).toBe(true)
      const dl =
        res.ok && res.result.download && typeof res.result.download === 'object'
          ? res.result.download
          : null
      const storedPath =
        dl && 'filePath' in dl && typeof dl.filePath === 'string' ? dl.filePath : ''
      expect(isCommittedAgentSessionAttachmentPath(storedPath)).toBe(true)
      const actual = Buffer.from(readFileSync(storedPath))
      expect(actual.byteLength).toBe(largeBytes.byteLength)
      expect(actual.equals(largeBytes)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
