import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_ATTACHMENTS_DIR_NAME,
  isCommittedAgentSessionAttachmentPath
} from '../../shared/agent-session/agent-session-attachments'
import {
  connectorAskerPrompt,
  connectorMessageShownText
} from '../../shared/connector-asker-prompt'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { larkChatActions } from './lark-actions'
import {
  APP_EXTERNAL,
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  historyTextMsg,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('Feishu/Lark group topic context (real router + bridge + stubbed REST)', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  const { dirs } = tracker
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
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
    await cleanupTopicHarness(tracker)
  })

  const createHarness = (options?: Parameters<typeof createTopicHarness>[1]) =>
    createTopicHarness(tracker, options)

  it('keeps topic media placeholders without auto-downloading, preserves them on long posts, and supports --download with admission checks', async () => {
    const pngRoot = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0,
      0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137
    ])
    const longBody = 'L'.repeat(2_300)
    const rootMsg = {
      message_id: 'om_root_shot',
      chat_id: 'oc_topic_grp',
      thread_id: 'omt_media',
      msg_type: 'image',
      create_time: '1700000200000',
      sender: { id: 'ou_member_sam', id_type: 'open_id', sender_type: 'user', tenant_key: 't' },
      body: { content: JSON.stringify({ image_key: 'img_root_shot' }) }
    }
    const outsiderMsg = {
      message_id: 'om_outsider_shot',
      chat_id: 'oc_topic_grp',
      thread_id: 'omt_media',
      root_id: 'om_root_shot',
      msg_type: 'image',
      create_time: '1700000201000',
      sender: { id: 'ou_teammate_lin', id_type: 'open_id', sender_type: 'user', tenant_key: 't' },
      body: { content: JSON.stringify({ image_key: 'img_outsider_shot' }) }
    }
    const botImgMsg = {
      message_id: 'om_bot_shot',
      chat_id: 'oc_topic_grp',
      thread_id: 'omt_media',
      root_id: 'om_root_shot',
      msg_type: 'image',
      create_time: '1700000202000',
      sender: { id: APP_EXTERNAL, id_type: 'app_id', sender_type: 'app', tenant_key: 't' },
      body: { content: JSON.stringify({ image_key: 'img_bot_shot' }) }
    }
    const longPostMsg = {
      message_id: 'om_long_post',
      chat_id: 'oc_topic_grp',
      thread_id: 'omt_media',
      root_id: 'om_root_shot',
      msg_type: 'post',
      create_time: '1700000203000',
      sender: { id: 'ou_owner_ada', id_type: 'open_id', sender_type: 'user', tenant_key: 't' },
      body: {
        content: JSON.stringify({
          title: 'Long report',
          content: [
            [
              { tag: 'text', text: longBody },
              { tag: 'img', image_key: 'img_long_post' }
            ]
          ]
        })
      }
    }
    const fileMsg = {
      message_id: 'om_file_doc',
      chat_id: 'oc_topic_grp',
      thread_id: 'omt_media',
      root_id: 'om_root_shot',
      msg_type: 'file',
      create_time: '1700000204000',
      sender: { id: 'ou_owner_ada', id_type: 'open_id', sender_type: 'user', tenant_key: 't' },
      body: { content: JSON.stringify({ file_key: 'file_diag_1', file_name: 'diag.pdf' }) }
    }
    const threadMessages: Record<string, Record<string, unknown>[]> = {
      omt_media: [
        rootMsg,
        outsiderMsg,
        botImgMsg,
        longPostMsg,
        fileMsg,
        historyTextMsg({
          id: 'om_media_ask1',
          threadId: 'omt_media',
          rootId: 'om_root_shot',
          createTime: '1700000205000',
          senderId: 'ou_owner_ada',
          senderType: 'user',
          text: '@_user_1 please inspect this'
        })
      ]
    }
    const { server, service, fake, bots, push } = await createHarness({
      threadMessages,
      messagesById: {
        om_root_shot: [rootMsg],
        om_outsider_shot: [outsiderMsg],
        om_bot_shot: [botImgMsg]
      }
    })
    const storeParent = mkdtempSync(join(tmpdir(), 'lark-topic-att-'))
    dirs.push(storeParent)
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(join(storeParent, AGENT_SESSION_ATTACHMENTS_DIR_NAME), {
        hasSession: () => true
      })
    )
    server.addResource('om_root_shot', 'img_root_shot', {
      bytes: pngRoot,
      contentType: 'image/png'
    })
    server.addResource('om_outsider_shot', 'img_outsider_shot', {
      bytes: pngRoot,
      contentType: 'image/png'
    })
    server.addResource('om_bot_shot', 'img_bot_shot', { bytes: pngRoot, contentType: 'image/png' })

    await push(APP_SCOUT, {
      id: 'om_media_ask1',
      threadId: 'omt_media',
      rootId: 'om_root_shot',
      createTime: '1700000205000',
      text: '@_user_1 please inspect this'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))

    // Zero automatic downloads on @mention.
    expect(server.resourceRequests).toEqual([])
    const rootRef = `lark:${APP_SCOUT}:oc_topic_grp:omt_media:om_root_shot`
    const longRef = `lark:${APP_SCOUT}:oc_topic_grp:omt_media:om_long_post`
    const fileRef = `lark:${APP_SCOUT}:oc_topic_grp:omt_media:om_file_doc`
    const ctx = fake.turns[0]!.asker!.context
    expect(ctx).toHaveLength(5)
    expect(ctx[0]).toEqual({
      kind: 'earlier',
      userId: 'ou_member_sam',
      name: 'Sam',
      text: `[image img_root_shot; \`orca lark read ${rootRef} --download img_root_shot\` saves it]`
    })
    expect(ctx[1]).toEqual({
      kind: 'no_access',
      userId: 'ou_teammate_lin',
      name: 'Lin',
      text: '[image]'
    })
    expect(ctx[2]).toEqual({ kind: 'bot', text: '[image]' })
    expect(ctx[3]).toMatchObject({ kind: 'earlier', userId: 'ou_owner_ada', name: 'Ada' })
    const longText = 'text' in ctx[3]! ? ctx[3].text : ''
    expect(longText).toContain('Long report\n')
    expect(longText).toContain('…\n\n')
    expect(longText).toContain(
      `[image img_long_post; \`orca lark read ${longRef} --download img_long_post\` saves it]`
    )
    expect(ctx[4]).toEqual({
      kind: 'earlier',
      userId: 'ou_owner_ada',
      name: 'Ada',
      text: `[file file_diag_1: diag.pdf; \`orca lark read ${fileRef} --download file_diag_1\` saves it]`
    })
    expect(
      connectorMessageShownText(connectorAskerPrompt('lark', fake.turns[0]!.asker!).text)
    ).toBe('please inspect this')

    // larkChatActions --download fetches the admitted screenshot, sniffs PNG, and stages bytes on disk.
    const actCtx = {
      bot: bots[0]!,
      runtime: {
        parts: {
          bots: {
            larkHost: service
          }
        }
      },
      wakingTarget: null
    }
    const dlRes = await larkChatActions.act(
      { verb: 'read', ref: rootRef, args: { download: 'img_root_shot' } },
      actCtx
    )
    expect(dlRes.ok).toBe(true)
    const dl = dlRes.ok && typeof dlRes.result.download === 'object' ? dlRes.result.download : null
    expect(dl).toMatchObject({ id: 'img_root_shot', name: 'image.png', type: 'image/png' })
    const storedPath = dl && 'filePath' in dl && typeof dl.filePath === 'string' ? dl.filePath : ''
    expect(isCommittedAgentSessionAttachmentPath(storedPath)).toBe(true)
    const savedBytes = Buffer.from(readFileSync(storedPath))
    expect(savedBytes.byteLength).toBe(pngRoot.byteLength)
    expect(savedBytes.equals(pngRoot)).toBe(true)
    expect(server.resourceRequests).toEqual([
      { messageId: 'om_root_shot', fileKey: 'img_root_shot', type: 'image' }
    ])

    // Non-admitted sender's, bot's, and wrong-key files are refused before downloadMessageResource.
    const [p0, p1, p2] = [
      `lark:${APP_SCOUT}:oc_topic_grp:omt_media:om_outsider_shot`,
      `lark:${APP_SCOUT}:oc_topic_grp:omt_media:om_bot_shot`,
      rootRef
    ]
    for (const [ref, download, refusal] of [
      [p0, 'img_outsider_shot', 'not_allowed'],
      [p1, 'img_bot_shot', 'not_allowed'],
      [p2, 'img_wrong_key', 'not_found']
    ]) {
      expect(
        await larkChatActions.act({ verb: 'read', ref, args: { download } }, actCtx)
      ).toMatchObject({ ok: false, refusal })
    }
    expect(server.resourceRequests).toHaveLength(1)

    // Unlisted human's post with text + inline image is not duplicated from teammateContext buffer.
    const linPost = {
      message_id: 'om_lin_post',
      chat_id: 'oc_topic_grp',
      thread_id: 'omt_media',
      root_id: 'om_root_shot',
      msg_type: 'post',
      create_time: '1700000208000',
      sender: { id: 'ou_teammate_lin', id_type: 'open_id', sender_type: 'user', tenant_key: 't' },
      body: {
        content: JSON.stringify({
          title: '',
          content: [
            [
              { tag: 'text', text: 'look here' },
              { tag: 'img', image_key: 'img_lin_2' }
            ]
          ]
        })
      }
    }
    threadMessages.omt_media!.push(
      linPost,
      historyTextMsg({
        id: 'om_media_ask2',
        threadId: 'omt_media',
        rootId: 'om_root_shot',
        createTime: '1700000209000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 check that too'
      })
    )
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_teammate_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_lin_post',
        chat_id: 'oc_topic_grp',
        chat_type: 'group',
        thread_id: 'omt_media',
        root_id: 'om_root_shot',
        create_time: '1700000208000',
        message_type: 'post',
        content: linPost.body.content
      }
    })
    await push(APP_SCOUT, {
      id: 'om_media_ask2',
      threadId: 'omt_media',
      rootId: 'om_root_shot',
      createTime: '1700000209000',
      text: '@_user_1 check that too'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))
    expect(fake.turns[1]!.asker?.context).toEqual([
      { kind: 'no_access', userId: 'ou_teammate_lin', name: 'Lin', text: 'look here\n\n[image]' }
    ])
  })

  it('does not grant public askers access to unmentioned bystanders files', async () => {
    const outsiderMsg = {
      message_id: 'om_pub_outsider',
      chat_id: 'oc_topic_grp',
      thread_id: 'omt_public',
      msg_type: 'image',
      create_time: '1700000300000',
      sender: { id: 'ou_teammate_lin', id_type: 'open_id', sender_type: 'user', tenant_key: 't' },
      body: { content: JSON.stringify({ image_key: 'img_pub_outsider' }) }
    }
    const { server, fake, bots, push } = await createHarness({
      threadMessages: {
        omt_public: [
          outsiderMsg,
          historyTextMsg({
            id: 'om_pub_ask',
            threadId: 'omt_public',
            rootId: 'om_pub_outsider',
            createTime: '1700000301000',
            senderId: 'ou_guest_maya',
            senderType: 'user',
            text: '@_user_1 what is this'
          })
        ]
      }
    })
    bots[0]!.larkApps![0]!.askPolicy = 'all'
    await push(APP_SCOUT, {
      id: 'om_pub_ask',
      threadId: 'omt_public',
      rootId: 'om_pub_outsider',
      senderOpenId: 'ou_guest_maya',
      createTime: '1700000301000',
      text: '@_user_1 what is this'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    expect(server.resourceRequests).toEqual([])
    expect(fake.turns[0]!.asker!.context).toEqual([
      { kind: 'no_access', userId: 'ou_teammate_lin', name: 'Lin', text: '[image]' }
    ])
  })
})
