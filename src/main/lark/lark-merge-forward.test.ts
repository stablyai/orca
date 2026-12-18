// Unit and end-to-end Feishu/Lark merge_forward expansion tests through real LarkHostService + FakeLarkServer.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkHostService } from './lark-host-service'
import { selectMergeForwardChildren } from './lark-merge-forward'
import { LarkRestClient, type LarkListedMessage } from './lark-rest-client'

const APP_SCOUT = 'cli_f4a9b2c1d8e70002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(32).fill(7)])
const PDF = Buffer.from('%PDF-1.7 forwarded spec')

describe('selectMergeForwardChildren', () => {
  it('filters root, nested merge_forward shells, and deleted entries, keeping chronological order', () => {
    const items: LarkListedMessage[] = [
      {
        messageId: 'om_root',
        msgType: 'merge_forward',
        createTime: '1700000005000',
        bodyContent: 'Merged and Forwarded Message'
      },
      {
        messageId: 'om_late',
        upperMessageId: 'om_root',
        msgType: 'text',
        createTime: '1700000003000',
        bodyContent: JSON.stringify({ text: 'second' })
      },
      {
        messageId: 'om_deleted',
        upperMessageId: 'om_root',
        msgType: 'text',
        createTime: '1700000002000',
        deleted: true,
        bodyContent: JSON.stringify({ text: 'recalled' })
      },
      {
        messageId: 'om_nested_shell',
        upperMessageId: 'om_root',
        msgType: 'merge_forward',
        createTime: '1700000001500',
        bodyContent: 'Merged and Forwarded Message'
      },
      {
        messageId: 'om_early',
        upperMessageId: 'om_nested_shell',
        msgType: 'text',
        createTime: '1700000001000',
        bodyContent: JSON.stringify({ text: 'first' })
      }
    ]
    expect(selectMergeForwardChildren(items, 'om_root').map((m) => m.messageId)).toEqual([
      'om_early',
      'om_late'
    ])
  })
})

describe('Lark merge_forward expansion (real LarkHostService + FakeLarkServer)', () => {
  let dir = ''
  let storeDir = ''
  let server: FakeLarkServer | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lark-merge-fwd-'))
    storeDir = mkdtempSync(join(tmpdir(), 'lark-merge-fwd-store-'))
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
    setAgentSessionAttachmentStore(null)
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    if (service) {
      service.stop()
      await service.stateStore.flush()
      service = null
    }
    if (server) {
      await server.close()
      server = null
    }
    rmSync(dir, { recursive: true, force: true })
    rmSync(storeDir, { recursive: true, force: true })
  })

  async function boot(
    options: { threadMessages?: Record<string, Record<string, unknown>[]> } = {}
  ) {
    const messagesById: Record<string, Record<string, unknown>[]> = {}
    const getMessageErrors: Record<string, { httpStatus: number; code: number; msg: string }> = {}
    server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_lark_merge_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      threadMessages: options.threadMessages,
      messagesById,
      getMessageErrors
    })
    await server.start()

    const store = new AgentSessionAttachmentStore(storeDir, { hasSession: () => true })
    setAgentSessionAttachmentStore(store)

    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      members: [{ id: 'ou_member_kai', name: 'Kai', source: 'lark', workspaceId: APP_SCOUT }]
    })
    const linked = new Set<string>()
    const deliveries: {
      externalId: string
      text: string
      images?: readonly string[]
      asker?: ConnectorAsker
    }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam captures start/send deliveries.
    const seam = {
      watch: () => () => {},
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        input: { prompt: string; images?: readonly string[]; asker?: ConnectorAsker }
      ) => {
        linked.add(key.externalId)
        deliveries.push({
          externalId: key.externalId,
          text: input.prompt,
          images: input.images,
          asker: input.asker
        })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        msg: { text: string; images?: readonly string[]; asker?: ConnectorAsker }
      ) => {
        deliveries.push({
          externalId: key.externalId,
          text: msg.text,
          images: msg.images,
          asker: msg.asker
        })
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => seam,
      host: () => ({}),
      getBots: () => [bot],
      isEnabled: () => true
    })
    await service.credentialStore.saveApp({
      botId: bot.id,
      appId: APP_SCOUT,
      appSecret: 'sec_lark_merge_1',
      region: 'feishu',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      ownerOpenId: 'ou_owner_lin',
      ownerName: 'Lin'
    })
    await service.start()
    await server.waitForClient(APP_SCOUT)
    return { server, deliveries, messagesById, getMessageErrors }
  }

  it('expands a DM merge_forward message with child text, images, and files in chronological order', async () => {
    const { server: srv, deliveries, messagesById } = await boot()

    messagesById.om_fwd_1 = [
      {
        message_id: 'om_fwd_1',
        msg_type: 'merge_forward',
        create_time: '1700000010000',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: { content: 'Merged and Forwarded Message' }
      },
      {
        message_id: 'om_child_2',
        upper_message_id: 'om_fwd_1',
        msg_type: 'image',
        create_time: '1700000002000',
        sender: { id: 'ou_member_kai', sender_type: 'user' },
        body: { content: JSON.stringify({ image_key: 'img_v2_fwd_shot' }) }
      },
      {
        message_id: 'om_child_1',
        upper_message_id: 'om_fwd_1',
        msg_type: 'text',
        create_time: '1700000001000',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        mentions: [{ key: '@_user_1', id: 'ou_member_kai', name: 'Kai' }],
        body: { content: JSON.stringify({ text: '@_user_1 please inspect this crash' }) }
      },
      {
        message_id: 'om_child_deleted',
        upper_message_id: 'om_fwd_1',
        msg_type: 'text',
        create_time: '1700000002500',
        deleted: true,
        sender: { id: 'ou_member_kai', sender_type: 'user' },
        body: { content: JSON.stringify({ text: 'should be skipped' }) }
      },
      {
        message_id: 'om_child_3',
        upper_message_id: 'om_fwd_1',
        msg_type: 'file',
        create_time: '1700000003000',
        sender: { id: 'ou_member_kai', sender_type: 'user' },
        body: { content: JSON.stringify({ file_key: 'file_v2_spec', file_name: 'spec.pdf' }) }
      }
    ]
    srv.addResource('om_child_2', 'img_v2_fwd_shot', { bytes: PNG, contentType: 'image/png' })
    srv.addResource('om_child_3', 'file_v2_spec', { bytes: PDF, contentType: 'application/pdf' })

    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_fwd_1',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'merge_forward',
        content: 'Merged and Forwarded Message'
      }
    })

    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(srv.getMessageRequests).toEqual([
      { appId: APP_SCOUT, messageId: 'om_fwd_1', userIdType: 'open_id' }
    ])
    const delivered = deliveries[0]!
    expect(delivered.text).not.toBe('Merged and Forwarded Message')
    expect(delivered.text).toContain('[Forwarded messages]')
    expect(delivered.text).toContain('Lin: @Kai please inspect this crash')
    expect(delivered.text).toContain('Kai: [image]')
    expect(delivered.text).toContain('Kai: [file: spec.pdf]')
    expect(delivered.text).not.toContain('should be skipped')
    expect(delivered.text.indexOf('Lin: @Kai please inspect this crash')).toBeLessThan(
      delivered.text.indexOf('Kai: [image]')
    )
    expect(delivered.images).toHaveLength(1)
    expect(Buffer.from(readFileSync(delivered.images![0]!))).toEqual(PNG)
    const pdfMatch = /\[file: spec\.pdf \([^)]+\), saved at ([^\]]+)\]/.exec(delivered.text)
    expect(pdfMatch).not.toBeNull()
    expect(Buffer.from(readFileSync(pdfMatch![1]!))).toEqual(PDF)
  })

  it('falls back to the container message_id for child resources on 404 and still delivers text when a resource cannot be downloaded', async () => {
    const { server: srv, deliveries, messagesById } = await boot()

    messagesById.om_fwd_res = [
      {
        message_id: 'om_fwd_res',
        msg_type: 'merge_forward',
        create_time: '1700000010000',
        body: { content: 'Merged and Forwarded Message' }
      },
      {
        message_id: 'om_sub_img',
        upper_message_id: 'om_fwd_res',
        msg_type: 'post',
        create_time: '1700000001000',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: {
          content: JSON.stringify({
            title: 'Error details',
            content: [
              [{ tag: 'text', text: 'Screenshot attached below' }],
              [{ tag: 'img', image_key: 'img_v2_container_owned' }]
            ]
          })
        }
      },
      {
        message_id: 'om_sub_missing',
        upper_message_id: 'om_fwd_res',
        msg_type: 'image',
        create_time: '1700000002000',
        sender: { id: 'ou_member_kai', sender_type: 'user' },
        body: { content: JSON.stringify({ image_key: 'img_v2_unavailable' }) }
      }
    ]
    // Keyed only on the outer container message_id to exercise fallback retry.
    srv.addResource('om_fwd_res', 'img_v2_container_owned', {
      bytes: PNG,
      contentType: 'image/png'
    })

    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_fwd_res',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'merge_forward',
        content: 'Merged and Forwarded Message'
      }
    })

    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(deliveries[0]!.text).toContain('Error details\nScreenshot attached below')
    expect(deliveries[0]!.images).toHaveLength(1)
    expect(deliveries[0]!.text).toContain('not attached: could not be downloaded')
    expect(
      srv.resourceRequests.some(
        (r) => r.messageId === 'om_sub_img' && r.fileKey === 'img_v2_container_owned'
      )
    ).toBe(true)
    expect(
      srv.resourceRequests.some(
        (r) => r.messageId === 'om_fwd_res' && r.fileKey === 'img_v2_container_owned'
      )
    ).toBe(true)
  })

  it('falls back with message_id and a user note when getMessage fails, and blocks strangers before fetching', async () => {
    const { server: srv, deliveries, messagesById, getMessageErrors } = await boot()

    // 1) Missing read permission returns a helpful fallback with message_id and a note card.
    getMessageErrors.om_fwd_denied = {
      httpStatus: 403,
      code: 99991672,
      msg: 'missing im:message:readonly'
    }
    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_fwd_denied',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'merge_forward',
        content: 'Merged and Forwarded Message'
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(deliveries[0]!.text).toContain('om_fwd_denied')
    expect(deliveries[0]!.text).toContain('missing message read permissions')
    expect(
      srv.ops.some(
        (op) =>
          op.kind === 'reply' &&
          op.targetId === 'om_fwd_denied' &&
          op.content?.includes('check bot message read permissions')
      )
    ).toBe(true)

    // 2) Stranger sending a merge_forward DM is refused with zero getMessage calls.
    const getCallsBefore = srv.getMessageRequests.length
    messagesById.om_fwd_stranger = [
      {
        message_id: 'om_secret',
        upper_message_id: 'om_fwd_stranger',
        msg_type: 'text',
        body: { content: JSON.stringify({ text: 'secret forwarded chat' }) }
      }
    ]
    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_stranger_eve' }, sender_type: 'user' },
      message: {
        message_id: 'om_fwd_stranger',
        chat_id: 'oc_dm_eve',
        chat_type: 'p2p',
        message_type: 'merge_forward',
        content: 'Merged and Forwarded Message'
      }
    })
    await vi.waitFor(() =>
      expect(srv.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_fwd_stranger')).toBe(
        true
      )
    )
    expect(deliveries).toHaveLength(1)
    expect(srv.getMessageRequests).toHaveLength(getCallsBefore)
  })

  it('expands an earlier merge_forward message when reading group topic history', async () => {
    const threadMessages: Record<string, Record<string, unknown>[]> = {
      omt_fwd_topic: [
        {
          message_id: 'om_topic_fwd',
          thread_id: 'omt_fwd_topic',
          msg_type: 'merge_forward',
          create_time: '1700000001000',
          sender: { id: 'ou_member_kai', sender_type: 'user' },
          body: { content: 'Merged and Forwarded Message' }
        },
        {
          message_id: 'om_topic_ask',
          thread_id: 'omt_fwd_topic',
          root_id: 'om_topic_fwd',
          msg_type: 'text',
          create_time: '1700000002000',
          sender: { id: 'ou_owner_lin', sender_type: 'user' },
          mentions: [{ key: '@_user_1', id: 'ou_bot_scout', name: 'Scout' }],
          body: { content: JSON.stringify({ text: '@_user_1 summarize the forwarded thread' }) }
        }
      ]
    }
    const { server: srv, deliveries, messagesById } = await boot({ threadMessages })
    messagesById.om_topic_fwd = [
      {
        message_id: 'om_topic_fwd',
        msg_type: 'merge_forward',
        create_time: '1700000001000',
        body: { content: 'Merged and Forwarded Message' }
      },
      {
        message_id: 'om_topic_child_1',
        upper_message_id: 'om_topic_fwd',
        msg_type: 'text',
        create_time: '1700000000100',
        sender: { id: 'ou_member_kai', sender_type: 'user' },
        body: { content: JSON.stringify({ text: 'Deploy v2.4 failed on staging' }) }
      },
      {
        message_id: 'om_topic_child_2',
        upper_message_id: 'om_topic_fwd',
        msg_type: 'text',
        create_time: '1700000000200',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: { content: JSON.stringify({ text: 'Rolling back to v2.3 now' }) }
      }
    ]

    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_topic_ask',
        chat_id: 'oc_group_eng',
        chat_type: 'group',
        thread_id: 'omt_fwd_topic',
        root_id: 'om_topic_fwd',
        message_type: 'text',
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }],
        content: JSON.stringify({ text: '@_user_1 summarize the forwarded thread' })
      }
    })

    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    const context = deliveries[0]!.asker?.context ?? []
    const texts = context.flatMap((item) => ('text' in item ? [item.text] : []))
    expect(texts.some((t) => t.includes('Deploy v2.4 failed on staging'))).toBe(true)
    expect(texts.some((t) => t.includes('Rolling back to v2.3 now'))).toBe(true)
  })

  it('LarkRestClient.getMessage parses upper_message_id and sends user_id_type=open_id', async () => {
    const { server: srv, messagesById } = await boot()
    messagesById.om_rest_fwd = [
      {
        message_id: 'om_rest_child',
        upper_message_id: 'om_rest_fwd',
        msg_type: 'text',
        create_time: '1700000000500',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: { content: JSON.stringify({ text: 'hello' }) }
      }
    ]
    const client = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec_lark_merge_1',
      region: 'feishu',
      baseUrl: srv.baseUrl
    })
    const items = await client.getMessage('om_rest_fwd')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      messageId: 'om_rest_child',
      upperMessageId: 'om_rest_fwd',
      msgType: 'text',
      senderId: 'ou_owner_lin',
      senderType: 'user'
    })
  })
})
