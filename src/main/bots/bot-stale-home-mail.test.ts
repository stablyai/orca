import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import type { Bot, BotAgent } from '../../shared/bot-types'
import { withBotHome } from '../../shared/bots/bot-home-of'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { createStructuredMailboxPointerHost } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import * as sessionCreate from '../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create'
import { botItemMailId, sendBotItemMail } from '../runtime/rpc/methods/bots-items-mail'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { makeTestBot } from './bot.test-fixture'
import { botMailSession } from './bot-mail-chat'
import { armBotMail, releaseArmedStaleHome, releaseStaleBotHome } from './bot-stale-home-release'

const HOME = '54889ba4-947c-4531-8221-8ab6aea262a9'
const ITEM = botItemMailId(1)

afterEach(() => {
  setStructuredAgentSessionHost(null)
  armBotMail({ bots: { list: () => [] } })
  vi.restoreAllMocks()
})

function rig(input: {
  agent: BotAgent
  provider: BotAgent
  switched?: boolean
  paused?: boolean
  /** Close succeeds and a new Home is saved, so replacement can finish. */
  replace?: boolean
  /** Reading the session record throws. */
  lookupFails?: boolean
}): {
  runtime: OrcaRuntimeService
  mail: OrchestrationDb
  bot: () => Bot
  closes: () => number
} {
  let bot = makeTestBot({
    agent: input.agent,
    chatAgent: 'grok',
    chatSessionId: HOME,
    folderWorkspaceId: 'bot-home',
    paused: input.paused === true
  })
  const record = agentSessionRecordFixture({
    sessionId: HOME,
    provider: input.provider,
    ...(input.switched ? { providerSwitchedAtFence: 2 } : {}),
    location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
  })
  record.lease = { ...record.lease, claimStatus: 'live' }
  const records = new Map<string, AgentSessionRecord>([[HOME, record]])
  const viewOf = (id: string) => {
    const saved = records.get(id)
    return saved ? agentSessionConversationView(saved) : null
  }
  const mail = new OrchestrationDb(':memory:')
  let closes = 0
  if (input.replace) {
    vi.spyOn(sessionCreate, 'createStructuredAgentSessionForWorktree').mockImplementation(
      async (args) => {
        const sessionId = args.envelope.sessionId
        records.set(
          sessionId,
          agentSessionRecordFixture({
            sessionId,
            provider: input.agent,
            location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
          })
        )
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Home open only reads ok; the id is the envelope's.
        return {
          ok: true,
          value: { sessionId }
        } as unknown as Awaited<
          ReturnType<typeof sessionCreate.createStructuredAgentSessionForWorktree>
        >
      }
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reach and replace read only these host fields.
  setStructuredAgentSessionHost({
    deps: {
      logger: { warn: () => {} },
      store: {
        getConversation: (id: string) => {
          if (input.lookupFails) {
            throw new Error('session-record-unreadable')
          }
          return viewOf(id)
        },
        listConversations: () =>
          [...records.values()].map((saved) => agentSessionConversationView(saved)),
        isSessionTabVisible: () => true
      }
    },
    getSessionTabId: () => null,
    hasSession: () => false,
    isSessionTabVisible: () => false,
    setUserConversationName: async () => null,
    setSessionTabVisibility: async () => {},
    conversation: async () => ({
      journal: { queuedMessages: { list: async () => [] } }
    }),
    reads: {
      agentStarting: () => false,
      startWindingDown: () => false
    },
    close: async (sessionId: string) => {
      closes += 1
      if (!input.replace) {
        throw new Error('no-close')
      }
      const saved = records.get(sessionId)
      if (saved) {
        saved.lease = {
          ...saved.lease,
          claimStatus: 'released',
          deathEvidence: { kind: 'pid-absent', detail: 'closed', observedAt: 1, ownerFence: 1 }
        }
      }
    }
  } as unknown as StructuredAgentSessionHost)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mail routing reads bots, the db, and the host installer.
  const runtime = {
    bots: {
      list: () => [bot],
      setHome: async (
        _id: string,
        of: Parameters<typeof withBotHome>[1],
        home: Parameters<typeof withBotHome>[2]
      ) => {
        bot = { ...bot, ...withBotHome(bot, of, home) }
        return bot
      }
    },
    getOrchestrationDb: () => mail,
    getExistingOrchestrationDb: () => mail,
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    ensureStructuredAgentSessionHost: async () => {},
    isActiveStructuredAgentSessionTab: () => false,
    chatTabPersonOf: () => 'no-one',
    chatTabPeople: () => [],
    closeChatTabs: async () => ({ hostList: true }),
    redriveStructuredSessionMail: () => {}
  } as unknown as OrcaRuntimeService
  return { runtime, mail, bot: () => bot, closes: () => closes }
}

function insertItemMail(mail: OrchestrationDb): void {
  mail.insertMessage({
    id: ITEM,
    from: BOT_ITEM_MAIL_SENDER,
    to: `orca_session_id:${HOME}`,
    type: 'status',
    subject: 'Item updated',
    body: 'The owner moved an item.',
    orcaAuthored: 'item-mail'
  })
  mail.markAsDelivered([ITEM], `orca_session_id:${HOME}`)
}

describe('bot mail after an agent change', () => {
  it('does not wake a Home still bound to the previous provider', async () => {
    const { runtime, mail } = rig({ agent: 'claude', provider: 'grok' })
    try {
      await expect(botMailSession(runtime, runtime.bots.list()[0]!, HOME)).rejects.toThrow(
        'bot_chat_close_failed: no-close'
      )
    } finally {
      mail.close()
    }
  })

  it('keeps mailing a Home that already runs the bot agent', async () => {
    const { runtime, mail } = rig({ agent: 'grok', provider: 'grok' })
    try {
      expect(await botMailSession(runtime, runtime.bots.list()[0]!, HOME)).toBe(HOME)
    } finally {
      mail.close()
    }
  })

  it('keeps mailing a Home switched in-chat while the bot stays on that recorded agent', async () => {
    const { runtime, mail } = rig({ agent: 'grok', provider: 'claude', switched: true })
    try {
      expect(await botMailSession(runtime, runtime.bots.list()[0]!, HOME)).toBe(HOME)
    } finally {
      mail.close()
    }
  })

  it('refuses a turn on a Home the bot left when that Home cannot be replaced yet', async () => {
    const { runtime, mail } = rig({ agent: 'claude', provider: 'grok' })
    try {
      expect(await releaseStaleBotHome(runtime, HOME)).toBe(true)
    } finally {
      mail.close()
    }
  })

  it('allows a turn on a Home that still runs the bot agent', async () => {
    const { runtime, mail } = rig({ agent: 'grok', provider: 'grok' })
    try {
      expect(await releaseStaleBotHome(runtime, HOME)).toBe(false)
    } finally {
      mail.close()
    }
  })

  it('does not start a structured turn when that wake must leave the previous agent', async () => {
    const { runtime, mail } = rig({ agent: 'claude', provider: 'grok' })
    armBotMail(runtime)
    const host = createStructuredMailboxPointerHost({
      narrowBatch: () => ({ messages: [], ended: [] }),
      beforeSend: () => {},
      mailHeld: () => false
    })
    try {
      await expect(
        host.send({
          sessionId: HOME,
          dispatchId: null,
          operationId: 'op-stale-home',
          expectedRuntimeFence: 1,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'status' }] },
          stillOwed: () => true
        })
      ).resolves.toEqual({ kind: 'refused' })
    } finally {
      mail.close()
    }
  })

  it('puts an item message already addressed to the old Home on the replacement', async () => {
    const { runtime, mail, bot } = rig({ agent: 'claude', provider: 'grok', replace: true })
    insertItemMail(mail)
    try {
      expect(await releaseStaleBotHome(runtime, HOME)).toBe(true)
      const next = bot().chatSessionId
      expect(next).not.toBe(HOME)
      expect(mail.getMessageById(ITEM)).toMatchObject({
        to_handle: `orca_session_id:${next}`,
        delivered_at: null,
        read: 0
      })
    } finally {
      mail.close()
    }
  })

  it('does not treat that item message as delivered while it still names the old Home', async () => {
    const { runtime, mail, bot } = rig({ agent: 'claude', provider: 'grok', replace: true })
    insertItemMail(mail)
    const owed = {
      id: 1,
      ownerBotId: bot().id,
      chatId: HOME,
      changes: []
    }
    try {
      expect(await sendBotItemMail(runtime, owed)).toBe(true)
      const next = bot().chatSessionId
      expect(next).not.toBe(HOME)
      expect(mail.getMessageById(ITEM)).toMatchObject({
        to_handle: `orca_session_id:${next}`,
        delivered_at: null,
        read: 0
      })
    } finally {
      mail.close()
    }
  })

  it('leaves a paused bot running Home alone when an item update arrives', async () => {
    const { runtime, mail, closes } = rig({ agent: 'claude', provider: 'grok', paused: true })
    try {
      expect(await botMailSession(runtime, runtime.bots.list()[0]!, HOME)).toBe(HOME)
      expect(await releaseStaleBotHome(runtime, HOME)).toBe(true)
      expect(closes()).toBe(0)
    } finally {
      mail.close()
    }
  })

  it('refuses the turn when the Home binding cannot be read', async () => {
    const { runtime, mail } = rig({ agent: 'grok', provider: 'grok', lookupFails: true })
    armBotMail(runtime)
    const host = createStructuredMailboxPointerHost({
      narrowBatch: () => ({ messages: [], ended: [] }),
      beforeSend: () => {},
      mailHeld: () => false
    })
    try {
      expect(await releaseArmedStaleHome(HOME)).toBe(true)
      await expect(
        host.send({
          sessionId: HOME,
          dispatchId: null,
          operationId: 'op-unreadable-home',
          expectedRuntimeFence: 1,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'status' }] },
          stillOwed: () => true
        })
      ).resolves.toEqual({ kind: 'refused' })
    } finally {
      mail.close()
    }
  })
})
