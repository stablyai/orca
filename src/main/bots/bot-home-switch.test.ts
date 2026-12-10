import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { botHomeAgent } from '../../shared/bots/bot-home-of'
import type { Bot } from '../../shared/bot-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { makeTestBot } from './bot.test-fixture'
import { botHomeSwitch } from './bot-home-switch'

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
const OTHER_HOME = 'other-home'
const ALICE = { accountId: 'acct-alice' }

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

/** A Claude chat with one finished turn, as the Home of `bot`, driven through the real host's send. */
async function setup(initial: Partial<Bot>) {
  let bot: Bot = makeTestBot({ id: 'bot-1', agent: 'claude', ...initial })
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      botHomeSwitch: botHomeSwitch({
        bots: () => [bot],
        setHome: async (_id, of, home, agent) => {
          const pointer =
            of === 'owner'
              ? { chatSessionId: home.sessionId, chatAgent: home.agent }
              : {
                  shares: bot.shares?.map((share) =>
                    share.kind === 'account' && share.accountId === of.accountId
                      ? { ...share, homeAgent: home }
                      : share
                  )
                }
          bot = { ...bot, ...(agent ? { agent } : {}), ...pointer }
          return bot
        }
      })
    }
  })
  const current = rig
  const first = await current.workingSend()
  await current.settleAccepted(first, 'turn-1')
  const append = (item: Parameters<ReturnType<typeof current.providerEvents>['appendItem']>[1]) =>
    current
      .providerEvents()
      .appendItem({ provider: 'claude', sessionId: THREAD, uuid: 'turn-1' }, item, {
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      })
  append({ kind: 'turn', turnId: 'turn-1', state: 'running' })
  append({
    kind: 'turn',
    turnId: 'turn-1',
    state: 'completed',
    outcome: 'success',
    completedAt: NOW
  })
  await current.host.flushStreamedEvents(SESSION)
  const dividers = async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    return page.ok
      ? page.page.items.filter(
          (item) =>
            item.body.kind === 'status' &&
            item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
        ).length
      : -1
  }
  // A send as Orca makes it into a Home: no pick of its own.
  const deliver = (text: string, pick?: { agent: 'codex' | 'claude' }) =>
    current.send(text, undefined, pick ? { targetSelection: pick } : undefined).result
  const provider = () => current.store.getRecord(SESSION)?.provider
  return {
    deliver,
    provider,
    dividers,
    settings: (agent: Bot['agent']) => {
      bot = { ...bot, agent }
    },
    queuedTarget: async (messageId: string) =>
      (
        await current.host
          .collaboratorsForTests()
          .sessions.get(SESSION)!
          .journal.queuedMessages.get(messageId)
      )?.targetSelection,
    bot: () => bot
  }
}

describe('a bot Home Chat follows the bot’s agent', () => {
  it('switches on an Orca-made send after Settings changes the agent, in the same chat with a divider', async () => {
    const home = await setup({ chatSessionId: SESSION, chatAgent: 'claude' })
    home.settings('codex')
    expect(await home.deliver('automation run')).toMatchObject({ ok: true })
    await eventually(() => expect(home.provider()).toBe('codex'))
    expect(await home.dividers()).toBe(1)
    expect(home.bot()).toMatchObject({ chatSessionId: SESSION, chatAgent: 'codex' })
  })

  it('follows a second Settings change back to the first agent', async () => {
    const home = await setup({ chatSessionId: SESSION, chatAgent: 'claude' })
    home.settings('codex')
    await home.deliver('one')
    await eventually(() => expect(home.provider()).toBe('codex'))
    home.settings('claude')
    // The codex turn is still running, so the message waits for it carrying the switch back.
    const reply = await home.deliver('two')
    if (!reply.ok || !('queued' in reply.value)) {
      throw new Error('expected the send to queue behind the running turn')
    }
    expect(await home.queuedTarget(reply.value.queued.messageId)).toMatchObject({ agent: 'claude' })
  })

  it('moves a teammate’s Home on its next message', async () => {
    const home = await setup({
      chatSessionId: OTHER_HOME,
      chatAgent: 'claude',
      shares: [
        {
          kind: 'account',
          shareId: 'share-alice',
          accountId: ALICE.accountId,
          name: 'Alice',
          email: 'alice@example.com',
          addedAt: 1,
          acceptedAt: 2,
          homeSessionId: SESSION,
          homeAgent: { sessionId: SESSION, agent: 'claude' }
        }
      ]
    })
    home.settings('codex')
    await home.deliver('hi')
    await eventually(() => expect(home.provider()).toBe('codex'))
    expect(botHomeAgent(home.bot(), ALICE)).toBe('codex')
  })

  it('keeps an agent the person picked in the chat, until Settings changes again', async () => {
    const home = await setup({ chatSessionId: SESSION, chatAgent: 'claude' })
    await home.deliver('typed', { agent: 'codex' })
    await eventually(() => expect(home.provider()).toBe('codex'))
    await home.deliver('later automation')
    expect(home.provider()).toBe('codex')
  })

  it('switches a Home whose agent was never recorded', async () => {
    const home = await setup({ chatSessionId: SESSION })
    home.settings('codex')
    await home.deliver('hi')
    await eventually(() => expect(home.provider()).toBe('codex'))
  })

  it('leaves a chat that is not a Home on its agent', async () => {
    const home = await setup({ chatSessionId: OTHER_HOME, chatAgent: 'claude' })
    home.settings('codex')
    await home.deliver('hi')
    expect(home.provider()).toBe('claude')
  })
})
