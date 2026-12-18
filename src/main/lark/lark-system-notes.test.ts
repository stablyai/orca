import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkHostService } from './lark-host-service'

const APP_HELPER = 'cli_a1b2c3d4e5f60009'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('Lark system notes', () => {
  let dir = ''
  let server: FakeLarkServer | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lark-system-notes-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    service?.stop()
    service = null
    if (server) {
      await server.close()
      server = null
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('posts attachment-only and dispatch-failure notes as grey Card 2.0 subtext while keeping unauthorized text unchanged', async () => {
    server = new FakeLarkServer()
    server.registerApp({
      appId: APP_HELPER,
      appSecret: 'sec_helper_1',
      botOpenId: 'ou_bot_helper',
      botName: 'Helper'
    })
    await server.start()

    const bot = makeTestBot({ id: 'bot-helper', name: 'Helper', members: [] })
    const startSeam = vi.fn().mockRejectedValue(new Error('host_start_failed'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only the seam methods LarkBridge calls.
    const seam = {
      watch: () => () => {},
      linkedChat: () => null,
      start: startSeam
    } as unknown as ExternalConversationSeam

    const serviceHost = {
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => seam,
      host: () => ({}),
      getBots: () => [bot],
      isEnabled: () => true
    }
    service = new LarkHostService(serviceHost)
    const cred = await service.credentialStore.saveApp({
      botId: bot.id,
      appId: APP_HELPER,
      appSecret: 'sec_helper_1',
      region: 'feishu',
      botOpenId: 'ou_bot_helper',
      botName: 'Helper',
      ownerOpenId: 'ou_owner_alex'
    })
    await service.start()
    await vi.waitFor(() =>
      expect(service!.wsManager.getConnectionState(APP_HELPER)).toBe('connected')
    )

    // 1) Unsupported sticker-only inbound message -> neutral grey Card 2.0 subtext, no turn started.
    await server.pushEvent(APP_HELPER, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_alex' }, sender_type: 'user' },
      message: {
        message_id: 'om_sticker_note',
        chat_id: 'oc_dm_note',
        chat_type: 'p2p',
        message_type: 'sticker',
        content: JSON.stringify({ file_key: 'file_v2_sticker' })
      }
    })
    await vi.waitFor(() =>
      expect(
        server!.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_sticker_note')
      ).toBe(true)
    )
    const stickerReply = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_sticker_note'
    )!
    expect(stickerReply.msgType).toBe('interactive')
    expect(JSON.parse(stickerReply.content!)).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        summary: {
          content:
            'Skipped unsupported attachment (images, documents, audio, and video are supported).'
        }
      },
      body: {
        elements: [
          {
            tag: 'markdown',
            content:
              '<font color="grey">Skipped unsupported attachment (images, documents, audio, and video are supported).</font>'
          }
        ]
      }
    })
    expect(startSeam).not.toHaveBeenCalled()

    // 2) Unauthorized sender notice stays plain text.
    await server.pushEvent(APP_HELPER, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_stranger_1' }, sender_type: 'user' },
      message: {
        message_id: 'om_unauth_note',
        chat_id: 'oc_dm_unauth',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'hello' })
      }
    })
    await vi.waitFor(() =>
      expect(
        server!.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_unauth_note')
      ).toBe(true)
    )
    expect(
      server.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_unauth_note')?.msgType
    ).toBe('text')

    // 3) Dispatch failure -> neutral grey Card 2.0 subtext.
    await expect(
      service.bridge.dispatchInbound({
        app: cred,
        bot,
        event: {
          appId: APP_HELPER,
          messageId: 'om_fail_dispatch',
          chatId: 'oc_dm_fail',
          chatType: 'p2p',
          msgType: 'text',
          content: JSON.stringify({ text: 'start me' }),
          senderOpenId: 'ou_owner_alex',
          senderType: 'user',
          mentions: []
        },
        text: 'start me',
        role: 'owner',
        isGroup: false,
        teammateContext: []
      })
    ).rejects.toThrow('host_start_failed')
    await vi.waitFor(() =>
      expect(
        server!.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_fail_dispatch')
      ).toBe(true)
    )
    const failReply = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_fail_dispatch'
    )!
    expect(failReply.msgType).toBe('interactive')
    expect(JSON.parse(failReply.content!)).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        summary: { content: "Couldn't start on this. Send it again." }
      },
      body: {
        elements: [
          {
            tag: 'markdown',
            content: '<font color="grey">Couldn\'t start on this. Send it again.</font>'
          }
        ]
      }
    })
  })
})
