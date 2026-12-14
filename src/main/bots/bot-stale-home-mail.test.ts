import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { BotAgent } from '../../shared/bot-types'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { createStructuredMailboxPointerHost } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { makeTestBot } from './bot.test-fixture'
import { botMailSession } from './bot-mail-chat'
import { armBotMail, releaseStaleBotHome } from './bot-stale-home-release'

const HOME = '54889ba4-947c-4531-8221-8ab6aea262a9'

afterEach(() => {
  setStructuredAgentSessionHost(null)
  armBotMail({ bots: { list: () => [] } })
})

function rig(input: { agent: BotAgent; provider: BotAgent; switched?: boolean }): {
  runtime: OrcaRuntimeService
  mail: OrchestrationDb
} {
  const bot = makeTestBot({
    agent: input.agent,
    chatAgent: 'grok',
    chatSessionId: HOME,
    folderWorkspaceId: 'bot-home'
  })
  const record = agentSessionRecordFixture({
    sessionId: HOME,
    provider: input.provider,
    ...(input.switched ? { providerSwitchedAtFence: 2 } : {}),
    location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
  })
  record.lease = { ...record.lease, claimStatus: 'live' }
  const view = agentSessionConversationView(record)
  const mail = new OrchestrationDb(':memory:')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reach and replace read only these host fields.
  setStructuredAgentSessionHost({
    deps: {
      logger: { warn: () => {} },
      store: {
        getConversation: (id: string) => (id === HOME ? view : null),
        listConversations: () => [view],
        isSessionTabVisible: () => true
      }
    },
    getSessionTabId: () => null,
    hasSession: () => false,
    reads: {
      agentStarting: () => false,
      startWindingDown: () => false
    },
    close: async () => {
      throw new Error('no-close')
    }
  } as unknown as StructuredAgentSessionHost)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mail routing reads bots, the db, and the host installer.
  const runtime = {
    bots: { list: () => [bot] },
    getOrchestrationDb: () => mail,
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    ensureStructuredAgentSessionHost: async () => {},
    isActiveStructuredAgentSessionTab: () => false
  } as unknown as OrcaRuntimeService
  return { runtime, mail }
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
})
