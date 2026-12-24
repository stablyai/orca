import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectorAskerHeader } from '../../shared/connector-asker-prompt'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const LIN = 'ou_teammate_lin'
const NO_ANSWER = { httpStatus: 0, code: 0, msg: '' }
const REFUSED = { httpStatus: 400, code: 232033, msg: 'no permission for external group' }

describe('the name of someone allowed through their Feishu/Lark group', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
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
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    await cleanupTopicHarness(tracker)
  })

  async function harness(options: Parameters<typeof createTopicHarness>[1] = {}, allowed = true) {
    const made = await createTopicHarness(tracker, options)
    if (allowed) {
      made.bots[0]!.members.push({
        id: 'oc_topic_grp',
        name: 'Release Room',
        source: 'lark',
        workspaceId: APP_SCOUT,
        kind: 'group'
      })
    }
    const { turns } = made.fake
    return {
      ...made,
      mention: (id: string, senderOpenId: string, threadId?: string) =>
        made.push(APP_SCOUT, {
          id,
          senderOpenId,
          text: `@_user_1 ${id}`,
          ...(threadId ? { threadId, rootId: 'om_root' } : {})
        }),
      arrived: (count: number) =>
        vi.waitFor(() => expect(turns).toHaveLength(count), { timeout: 8_000 }),
      header: (index: number) => connectorAskerHeader('lark', turns[index]!.asker!)
    }
  }

  it('is told on a new @mention and in a topic Orca could not read, with one lookup and nothing saved', async () => {
    const h = await harness({ groupMsgMissing: true })
    await h.mention('om_new', LIN)
    await h.arrived(1)
    await h.mention('om_topic', LIN, 'omt_unread')
    await h.arrived(2)

    expect(h.header(0)).toContain(`from <@${LIN}|Lin>, who has access`)
    expect(h.header(1)).toContain(`from <@${LIN}|Lin>, who has access`)
    expect(h.fake.turns[1]!.asker?.context).toEqual([{ kind: 'unreadable' }])
    expect(h.server.chatMemberRequests).toHaveLength(1)
    expect(h.stateStore.findSeenPersonName(APP_SCOUT, LIN)).toBe('')
  })

  it('is not looked up for someone Orca can name, a direct message, or someone without access', async () => {
    const h = await harness({}, false)
    await h.mention('om_stranger', LIN)
    await h.mention('om_known', 'ou_member_sam')
    await h.arrived(1)
    await h.server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm',
        chat_id: 'oc_dm_ada',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'hello' })
      }
    })
    await h.arrived(2)

    expect(h.fake.turns.map((turn) => turn.deliveryId)).toEqual(['om_known', 'om_dm'])
    expect(h.header(0)).toContain('from <@ou_member_sam|Sam>')
    expect(h.header(1)).toContain('from <@ou_owner_ada> (your owner)')
    expect(h.server.chatMemberRequests).toEqual([])
  })

  it('stays an id when the lookup is refused or the person is not in the list', async () => {
    const h = await harness({ chatMembersError: REFUSED })
    await h.mention('om_refused', LIN)
    await h.arrived(1)
    expect(h.header(0)).toContain(`from <@${LIN}>, who has access`)

    const other = await harness()
    await other.mention('om_missing', 'ou_not_listed')
    await other.arrived(1)
    expect(other.header(0)).toContain('from <@ou_not_listed>, who has access')
  })

  it('never lets a later message in the conversation overtake one waiting on a slow lookup', async () => {
    const h = await harness({ chatMembersError: NO_ANSWER })
    // Once handed over, the first no longer holds the second: a Stop must reach both.
    const start = h.fake.seam.start
    vi.spyOn(h.fake.seam, 'start').mockImplementation(async (...args) => {
      await start(...args)
      return new Promise<never>(() => {})
    })
    await h.mention('om_first', LIN)
    await vi.waitFor(() => expect(h.server.chatMemberRequests).toHaveLength(1))
    const [thread] = h.stateStore.listThreadsForApp(APP_SCOUT)
    await h.mention('om_second', 'ou_member_sam', thread!.threadId)
    await h.arrived(2)

    expect(h.fake.turns.map((turn) => turn.deliveryId)).toEqual(['om_first', 'om_second'])
    expect(h.fake.turns[1]!.externalId).toBe(h.fake.turns[0]!.externalId)
    expect(h.header(0)).toContain(`from <@${LIN}>, who has access`)
  })

  it('waits for the topic and the name within one limit, not one after the other', async () => {
    const h = await harness({ listMessagesDelayMs: 6_000, chatMembersError: NO_ANSWER })
    const sentAt = performance.now()
    await h.mention('om_slow', LIN, 'omt_slow')
    await h.arrived(1)
    expect(performance.now() - sentAt).toBeLessThan(3_500)
  })
})
