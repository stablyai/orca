import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { afterEach, describe, expect, it } from 'vitest'
import { createAutomationLaunchGate } from './launch/automation-launch-gate'
import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRunMessage } from '../../shared/automations/automation-run-message'
import type { BotRequestAsker } from '../../shared/bots/access/bot-acts-for'
import { automationHomeOf, type BotHomeOf } from '../../shared/bots/chats/bot-home-of'
import type { BotAccountShare } from '../../shared/bots/sharing/bot-team-shares'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { withCallerHome } from '../runtime/rpc/methods/automations/runs-in-caller-chat'
import type { BotRunFields } from '../bots/runs/bot-run-message-body'
import { readBotActingTurn } from '../bots/access/bot-request-asker'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  createBotAutomationDispatcher,
  type BotAutomationSessions,
  type BotRunThreads
} from './bot-automation-launch'
import type { LinkableChat } from '../external-conversations/external-conversation-chat-delivery'
import type { ConversationKey } from '../external-conversations/external-conversation-types'

const ALICE_ID = 'acct-alice'
const alice: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: ALICE_ID,
  name: 'Alice',
  workspaceId: null,
  role: 'member'
}
const OWNER: BotRequestAsker[] = [{ kind: 'owner' }]
const aliceShare: BotAccountShare = {
  kind: 'account',
  shareId: 'share-alice',
  accountId: ALICE_ID,
  name: 'Alice',
  email: 'alice@example.com',
  addedAt: 1,
  acceptedAt: 2
}
const bot = makeTestBot({ chatSessionId: 'owner-home', shares: [aliceShare] })
const personName = (accountId: string) => (accountId === ALICE_ID ? 'Alice' : null)

// Chats of the agent: whom each acts for, as Orca recorded it.
const ACTS_FOR: Record<string, BotRequestAsker[]> = {
  'alice-chat': [alice],
  'owner-chat': OWNER
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stamping reads only this record.
const db = {
  botConversationActsFor: {
    listBotConversationActsFor: (roots: readonly string[]) =>
      new Map(
        roots.flatMap((root) => (ACTS_FOR[root] ? [[root, { actsFor: ACTS_FOR[root] }]] : []))
      )
  }
} as unknown as OrchestrationDb
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stamping reads the agent list and these records.
const runtime = {
  parts: {
    bots: { records: { list: () => [bot], shareRoles: { teamOf: () => undefined } } },
    orchestration: {
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db
    },
    commands: {
      automations: {
        listRuns: () => [],
        show: () => {
          throw new Error('gone')
        }
      }
    }
  }
} as unknown as OrcaRuntimeService

function installBotChats(): void {
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const records = ['alice-chat', 'owner-chat'].map((sessionId) => ({
    sessionId,
    location: { workspaceId: home }
  }))
  const host = {
    deps: {
      store: {
        getConversation: (id: string) => records.find((record) => record.sessionId === id),
        listConversations: () => records
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stamping reads only where a chat lives.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

const TARGET = (runsIn: AutomationBotTarget['runsIn']): AutomationBotTarget => ({
  botId: bot.id,
  runsIn,
  resultsTo: 'chat'
})

/** What the dispatcher sent where, for one automation's run. */
async function launch(
  target: AutomationBotTarget,
  overrides?: {
    automation?: Partial<Automation>
    run?: Partial<AutomationRun>
    threads?: BotRunThreads
  }
) {
  const sent: {
    actsFor?: BotRequestAsker[]
    home?: BotHomeOf
    run?: BotRunFields
    text?: string
    notStarted?: BotRequestAsker[]
    shownTabs: string[]
  } = { shownTabs: [] }
  const send = { sessionId: 's-1', clientMessageId: 'm-1', fingerprint: 'f' }
  const sessions: BotAutomationSessions = {
    startConversation: async (_bot, input) => {
      sent.actsFor = [...input.actsFor.actsFor]
      sent.run = input.run
      sent.text = input.text
      return send
    },
    sendToBotChat: async () => send,
    sendToSession: async () => send,
    release: async () => {},
    showTab: async (_bot, sessionId) => {
      sent.shownTabs.push(sessionId)
    },
    sendToChat: async (_bot, home, text, run) => {
      sent.home = home
      sent.run = run
      sent.text = text
      return send
    },
    homeOf: (_bot, saved) => (saved ? automationHomeOf(saved, () => 'owner') : 'owner')
  }
  const dispatch = createBotAutomationDispatcher(
    sessions,
    {
      watch: async () => ({ next: () => new Promise(() => {}), dispose: () => {} }),
      deliver: async () => ({ status: 'completed', outputSnapshot: null }),
      couldNotStart: () => {}
    },
    overrides?.threads,
    () => BOT_WORK_CHOICE_DEFAULTS
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test run reads only these fields.
  const automation = {
    id: 'a-1',
    name: 'Morning check',
    prompt: 'Check the build.',
    enabled: true,
    bot: target,
    ...overrides?.automation
  } as Automation
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test run reads only these fields.
  const run = {
    id: 'r-1',
    trigger: 'manual',
    title: 'Morning check',
    ...overrides?.run
  } as AutomationRun
  await dispatch({
    automation,
    run,
    target: { ok: true, cwd: '/', bot, workspaceId: 'w1', runsIn: target.runsIn },
    gate: createAutomationLaunchGate(() => true)
  })
  return sent
}

function runMessage(run: AutomationRunMessage, itemId = 'm1'): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Check the build.' }],
      memorySource: 'automation',
      origin: 'automation-run',
      automationRun: run
    }
  }
}

const lookups = (conversationActsFor: readonly BotRequestAsker[]) => ({
  requestIdsOf: () => [],
  botRequestActsFor: () => null,
  conversationActsFor,
  conversationWorkspaceId: null,
  personName
})

describe('a teammate’s automation acts for the teammate', () => {
  afterEach(() => setStructuredAgentSessionHost(null))

  it('is stamped with the teammate made in their chat, whatever it runs in; the owner’s is not', async () => {
    installBotChats()
    for (const runsIn of ['new', 'chat'] as const) {
      expect((await withCallerHome(runtime, 'alice-chat', TARGET(runsIn))).home).toBe(ALICE_ID)
      expect(await withCallerHome(runtime, 'owner-chat', TARGET(runsIn))).toEqual(TARGET(runsIn))
    }
    expect(await withCallerHome(runtime, undefined, TARGET('new'))).toEqual(TARGET('new'))
  })

  it('opens its new conversation for the teammate, and that turn acts for them alone', async () => {
    const sent = await launch({ ...TARGET('new'), home: ALICE_ID })
    expect(sent.actsFor).toEqual([alice])
    const message = sent.run!.automationRun!
    expect(message.home).toBe(ALICE_ID)
    expect(readBotActingTurn([runMessage(message)], lookups(sent.actsFor!)).askers).toEqual([alice])
  })
})

describe('a run whose chat is listed under the bot', () => {
  it.each([
    [{ runsIn: 'new', resultsTo: 'none', showRunChat: true }, ['s-1']],
    [{ runsIn: 'new', resultsTo: 'none' }, []],
    // Saved flags another choice left behind change nothing.
    [{ runsIn: 'new', resultsTo: 'chat', showRunChat: true }, []],
    [{ runsIn: 'chat', resultsTo: 'none', showRunChat: true }, []]
  ] as const)('%o shows %o', async (target, shown) => {
    expect((await launch({ botId: bot.id, ...target })).shownTabs).toEqual(shown)
  })
})

describe('Slack thread automation adoption propagates validated slackPlace', () => {
  const opaqueConv = { source: 'slack' as const, externalId: 'trigger:abc123deadbeef' }
  const slackEvent = (extra: Partial<NonNullable<AutomationRun['event']>> = {}) => ({
    triggerId: 'tr-1',
    source: 'slack' as const,
    event: 'message' as const,
    key: 'T9:C9:1999999999.000999',
    subject: 'T1:C1:1800000000.000100',
    occurredAt: 1,
    conversation: opaqueConv,
    ...extra
  })

  it('carries slackPlace from event.subject on actual adoption (including reactions), never event.key, post-only, replay or another owner', async () => {
    const adopted: { key: ConversationKey; chat: LinkableChat }[] = []
    const threads: BotRunThreads = {
      adopt: (key, chat) => {
        adopted.push({ key, chat })
        return true
      }
    }
    const target: AutomationBotTarget = { botId: bot.id, runsIn: 'new', resultsTo: 'thread' }
    const place = { teamId: 'T1', channelId: 'C1', threadTs: '1800000000.000100' }

    await launch(target, {
      run: { trigger: 'event', event: slackEvent({ account: 'user-a' }) },
      threads
    })
    expect(adopted[0]!.chat.account).toBe('user-a')
    await launch(target, {
      run: {
        trigger: 'event',
        event: slackEvent({ event: 'reaction', key: 'reaction:T9:C9:1999999999.000999:eyes:U1' })
      },
      threads
    })
    expect(adopted.map((entry) => entry.chat.slackPlace)).toEqual([place, place])

    // Missing/invalid event.subject never falls back to event.key.
    adopted.length = 0
    await launch(target, {
      run: { trigger: 'event', event: slackEvent({ subject: undefined }) },
      threads
    })
    expect(adopted.map((entry) => entry.chat.slackPlace)).toEqual([undefined])

    // Manual replay, post-only (runsIn: 'chat'), and existing thread owner never adopt.
    adopted.length = 0
    await launch(target, { run: { trigger: 'manual', event: slackEvent() }, threads })
    await launch(
      { botId: bot.id, runsIn: 'chat', resultsTo: 'thread' },
      { run: { trigger: 'event', event: slackEvent() }, threads }
    )
    const ownerConv = { source: 'slack' as const, externalId: 'T1:C1:1800000000.000100:U0BOT' }
    await launch(target, {
      run: {
        trigger: 'event',
        event: slackEvent({ threadOwner: { conversation: ownerConv, actsFor: null } })
      },
      threads: {
        ...threads,
        ownerChat: async () => ({ worktreeId: 'w1', sessionId: 'owner-s', agent: 'claude' })
      }
    })
    expect(adopted).toEqual([])
  })
})
