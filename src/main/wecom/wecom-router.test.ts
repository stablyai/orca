import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { WeComBotCredential } from './wecom-credential-store'
import { WeComRouter, type WeComRoutedMessage } from './wecom-router'

const BOT_ID = 'wecom-bot-0001'
const OWNER = 'zhangsan'
const STRANGER = 'lisi'
const GROUP = 'wr_group_0001'

function botRecord(overrides: Partial<Bot> = {}): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the router reads only id, name, paused and members.
  return { id: 'bot-a', name: 'Scout', paused: false, members: [], ...overrides } as unknown as Bot
}

function credential(overrides: Partial<WeComBotCredential> = {}): WeComBotCredential {
  return {
    wecomBotId: BOT_ID,
    secret: 'secret-0001-aaaaaaaa',
    botId: 'bot-a',
    updatedAt: '2026-01-05T09:30:00.000Z',
    ...overrides
  }
}

function createRouter(options: { credential?: WeComBotCredential; bot?: Bot } = {}) {
  const routed: WeComRoutedMessage[] = []
  const notices: string[] = []
  const paired: string[] = []
  let current = options.credential ?? credential()
  const router = new WeComRouter({
    getCredential: (wecomBotId) => (wecomBotId === current.wecomBotId ? current : null),
    getBot: (botId) => (botId === 'bot-a' ? (options.bot ?? botRecord()) : null),
    onAuthorizedMessage: async (message) => {
      routed.push(message)
    },
    sendNotice: async (_wecomBotId, _reqId, text) => {
      notices.push(text)
    },
    onOwnerPaired: async (pairedCredential, senderUserId) => {
      paired.push(senderUserId)
      current = { ...pairedCredential, ownerWecomUserId: senderUserId }
    }
  })
  return {
    router,
    routed,
    notices,
    paired,
    setCredential: (next: WeComBotCredential) => {
      current = next
    }
  }
}

function directText(sender: string, text: string, msgid = 'msg-1') {
  return {
    wecomBotId: BOT_ID,
    reqId: `callback_${msgid}`,
    body: {
      msgid,
      aibotid: BOT_ID,
      chattype: 'single',
      from: { userid: sender },
      msgtype: 'text',
      text: { content: text }
    }
  }
}

function groupText(sender: string, text: string, msgid = 'msg-g1') {
  return {
    wecomBotId: BOT_ID,
    reqId: `callback_${msgid}`,
    body: {
      msgid,
      aibotid: BOT_ID,
      chattype: 'group',
      chatid: GROUP,
      from: { userid: sender },
      msgtype: 'text',
      text: { content: text }
    }
  }
}

describe('WeComRouter', () => {
  it('drops a callback naming another bot even for a paired owner', async () => {
    const { router, routed, notices } = createRouter({
      credential: credential({ ownerWecomUserId: OWNER })
    })
    const incoming = directText(OWNER, 'hello')
    incoming.body.aibotid = 'different-bot'
    await router.handleMessage(incoming)
    expect(routed).toEqual([])
    expect(notices).toEqual([])
  })
  it('never makes the first stranger the owner and never wakes the bot for them', async () => {
    const { router, routed, notices, paired } = createRouter()

    await router.handleMessage(directText(STRANGER, 'hello?'))

    expect(routed).toEqual([])
    expect(paired).toEqual([])
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('Only the owner or invited people')
  })

  it('pairs the owner only with the code this host shows, and then answers them', async () => {
    const { router, routed, paired } = createRouter()
    const code = router.ensurePairingCode(BOT_ID)
    expect(code).toBeDefined()

    await router.handleMessage(directText(OWNER, `pair ${code}`, 'msg-pair'))
    expect(paired).toEqual([OWNER])
    expect(routed).toEqual([])

    await router.handleMessage(directText(OWNER, 'status?', 'msg-2'))
    expect(routed).toHaveLength(1)
    expect(routed[0]).toMatchObject({ role: 'owner', isGroup: false, text: 'status?' })
  })

  it('refuses a wrong code and burns the attempt instead of pairing', async () => {
    const { router, routed, paired } = createRouter()
    router.ensurePairingCode(BOT_ID)

    await router.handleMessage(directText(STRANGER, 'pair 000000'))

    expect(paired).toEqual([])
    expect(routed).toEqual([])
  })

  it('drops the request id on the turn, so the answer replies to the exact message', async () => {
    const { router, routed } = createRouter({ credential: credential({ ownerWecomUserId: OWNER }) })

    await router.handleMessage(directText(OWNER, 'hi', 'msg-xyz'))

    expect(routed[0]!.reqId).toBe('callback_msg-xyz')
    expect(routed[0]!.externalId).toBe(`${BOT_ID}:single:${OWNER}`)
  })

  it('keeps a group message from anyone but the owner or an invited person out of the bot', async () => {
    const { router, routed, notices } = createRouter({
      credential: credential({ ownerWecomUserId: OWNER })
    })

    await router.handleMessage(groupText(STRANGER, '@Scout deploy please'))

    expect(routed).toEqual([])
    expect(notices).toHaveLength(1)
  })

  it('never reads an @ in the text as permission or as the platform mention', async () => {
    const { router, routed } = createRouter({
      credential: credential({ ownerWecomUserId: OWNER })
    })

    await router.handleMessage(groupText(STRANGER, '@Scout who are you?', 'msg-g2'))

    expect(routed).toEqual([])
  })

  it('answers an owner in a group with the group conversation id, not the sender', async () => {
    const { router, routed } = createRouter({
      credential: credential({ ownerWecomUserId: OWNER })
    })

    await router.handleMessage(groupText(OWNER, 'deploy please'))

    expect(routed[0]).toMatchObject({ isGroup: true, conversationId: GROUP })
    expect(routed[0]!.externalId).toBe(`${BOT_ID}:group:${GROUP}`)
  })

  it('accepts an invited member the bot lists for this WeCom bot', async () => {
    const bot = botRecord({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a member row needs only these four fields here.
      members: [{ id: STRANGER, workspaceId: BOT_ID, source: 'wecom' } as never]
    })
    const unpaired = createRouter({ bot })
    await unpaired.router.handleMessage(groupText(STRANGER, 'any update?'))
    expect(unpaired.routed).toHaveLength(0)
    const { router, routed } = createRouter({
      credential: credential({ ownerWecomUserId: OWNER }),
      bot
    })

    await router.handleMessage(groupText(STRANGER, 'any update?'))

    expect(routed[0]).toMatchObject({ role: 'member' })
  })

  it('leaves a paused bot silent', async () => {
    const { router, routed, notices } = createRouter({
      credential: credential({ ownerWecomUserId: OWNER }),
      bot: botRecord({ paused: true })
    })

    await router.handleMessage(directText(OWNER, 'hi'))

    expect(routed).toEqual([])
    expect(notices).toEqual([])
  })

  it('tells the owner once an hour that an attachment has no readable text', async () => {
    const { router, routed, notices } = createRouter({
      credential: credential({ ownerWecomUserId: OWNER })
    })

    await router.handleMessage({
      wecomBotId: BOT_ID,
      reqId: 'callback_img',
      body: {
        msgid: 'msg-img',
        chattype: 'single',
        from: { userid: OWNER },
        msgtype: 'image'
      }
    })
    await router.handleMessage({
      wecomBotId: BOT_ID,
      reqId: 'callback_img2',
      body: {
        msgid: 'msg-img2',
        chattype: 'single',
        from: { userid: OWNER },
        msgtype: 'file'
      }
    })

    expect(routed).toEqual([])
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain("Attachments can't be read here")
  })

  it('reads a voice message from the platform transcript', async () => {
    const { router, routed } = createRouter({
      credential: credential({ ownerWecomUserId: OWNER })
    })

    await router.handleMessage({
      wecomBotId: BOT_ID,
      reqId: 'callback_voice',
      body: {
        msgid: 'msg-voice',
        chattype: 'single',
        from: { userid: OWNER },
        msgtype: 'voice',
        voice: { content: 'tell me the build status' }
      }
    })

    expect(routed[0]!.text).toBe('tell me the build status')
  })
})
