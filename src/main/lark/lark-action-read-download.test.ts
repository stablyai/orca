import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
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
      {
        bot: BOT,
        runtime: { parts: { bots: {} } },
        wakingTarget: null,
        readIsFor: async () => ({ kind: 'owner' })
      },
      async () => null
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
      {
        bot: BOT,
        runtime: { parts: { bots: {} } },
        wakingTarget: null,
        readIsFor: async () => ({ kind: 'owner' })
      },
      async () => null
    )
    expect(noStore).toMatchObject({ ok: false, refusal: 'unavailable' })
    expect(downloadMessageResource).not.toHaveBeenCalled()
  })
})
