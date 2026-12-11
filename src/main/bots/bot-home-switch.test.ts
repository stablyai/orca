import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../shared/agent-session/journal/agent-session-turn-notice'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { agentSessionRefusalError } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { botHome, type BotHomeOf } from '../../shared/bots/bot-home-of'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  claudeAndCodexDeclared,
  structuredAgentsDeclaringNothing
} from '../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/providers/structured-agent-registry'
import { makeTestBot } from './bot.test-fixture'
import { botHomeSwitch } from './bot-home-switch'

const ALICE = { accountId: 'acct-alice' }
const HOMES: Record<string, { variable: string; path: string }> = {
  claude: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' },
  codex: { variable: 'CODEX_HOME', path: '/private-fixture/codex' },
  gemini: { variable: 'GEMINI_HOME', path: '/private-fixture/gemini' },
  pi: { variable: 'PI_CODING_AGENT_DIR', path: '/private-fixture/pi' }
}

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** The rig's Claude chat as a bot's Home, with one answered turn, on the real host and the real owner. */
async function home(
  saved: Partial<Bot>,
  hooks: {
    account?: (agent: string) => Promise<{ variable: string; path: string }>
    installed?: (agent: string) => Promise<boolean>
    /** Holds each save of a Home's agent until it settles. */
    saving?: Promise<void>
  } = {}
) {
  let bot = makeTestBot({ id: 'bot-1', agent: 'claude', chatSessionId: SESSION, ...saved })
  const base = claudeAndCodexDeclared()
  const codex = base.definition('codex')!
  const setHome = vi.fn(
    async (_id: string, of: BotHomeOf, pointer: { sessionId: string; agent: Bot['agent'] }) => {
      await hooks.saving
      bot =
        of === 'owner'
          ? { ...bot, chatSessionId: pointer.sessionId, chatAgent: pointer.agent }
          : {
              ...bot,
              shares: bot.shares?.map((s) =>
                s.kind === 'account' && s.accountId === of.accountId
                  ? { ...s, homeAgent: { sessionId: pointer.sessionId, agent: pointer.agent } }
                  : s
              )
            }
      return bot
    }
  )
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      agents: new StructuredAgentRegistry([
        ...base.registrations(),
        ...structuredAgentsDeclaringNothing([
          { ...codex, agent: 'gemini' },
          { ...codex, agent: 'pi' }
        ]).registrations()
      ]),
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: hooks.account ?? (async (agent) => HOMES[agent]!),
      owedSwitch: botHomeSwitch({
        bots: () => [bot],
        setHome,
        ...(hooks.installed ? { installed: hooks.installed } : {})
      })
    }
  })
  const current = rig
  const reply = async (turnId: string, text: string) => {
    current
      .providerEvents()
      .appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    await current.host.flushStreamedEvents(SESSION)
  }
  const first = await current.workingSend()
  await reply('turn-1', 'The codeword is PELICAN-42.')
  await current.settleAccepted(first, 'first')
  let turns = 0
  const items = async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    return page.ok ? page.page.items : []
  }
  return {
    rig: current,
    bot: () => bot,
    /** A bot saved by a build from before Homes recorded their agent. */
    forgetHomeAgent: () => {
      const { chatAgent: _recorded, ...rest } = bot
      bot = rest
    },
    /** As Settings and `orca bot set --agent` save it: a new agent with its own model, if any. */
    settings: (agent: Bot['agent'], launch?: Bot['launch']) => {
      bot = { ...bot, agent, launch }
    },
    setHome,
    provider: () => current.store.getRecord(SESSION)?.provider,
    /** Sends as `send` does and waits for the provider to get it; returns what it got. */
    deliver: async (text: string, options: Parameters<QueuedMessageTestRig['send']>[2] = {}) => {
      const before = current.dispatch.mock.calls.length
      const sent = current.send(text, undefined, options)
      expect(await sent.result).toMatchObject({ ok: true })
      await eventually(() => {
        if (
          current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting'
        ) {
          current.proveOpen()
        }
        expect(current.dispatch.mock.calls.length).toBe(before + 1)
      })
      return { id: sent.id, call: current.dispatch.mock.calls[before]![0] }
    },
    /** The provider's turn starting or ending, as its event stream reports it. */
    turn: async (turnId: string, state: 'running' | 'completed') => {
      current
        .providerEvents()
        .appendItem(
          { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-${state}` },
          state === 'running'
            ? { kind: 'turn', turnId, state, startedAt: 1 }
            : { kind: 'turn', turnId, state, outcome: 'success', completedAt: 2 },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
      await current.host.flushStreamedEvents(SESSION)
      await eventually(() =>
        expect(Boolean(current.host.publishedWork(SESSION)?.activeTurn)).toBe(state === 'running')
      )
    },
    /** Settles the provider's take of a message, as the rig's dispatch awaits. */
    settle: (id: string) => current.settleAccepted(id, `turn-${++turns}`),
    dividers: async () =>
      (await items()).filter(
        (item) =>
          item.body.kind === 'status' &&
          item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
      ),
    notices: async () =>
      (await items()).flatMap((item) =>
        item.body.kind === 'status' &&
        item.body.presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION
          ? [item.body.text]
          : []
      ),
    setPermission: (permissionMode: 'ask' | 'full-access') =>
      current.store.replaceSessionOptions({
        sessionId: SESSION,
        fence: current.store.getConversation(SESSION)!.currentFence,
        permissionMode,
        now: 2
      })
  }
}

function text(call: { body: { blocks: readonly { type: string; text?: string }[] } }): string {
  return call.body.blocks.map((block) => block.text ?? '').join('\n')
}

describe('a bot Home Chat switches to its bot’s new agent in place', () => {
  it('1. the next message of any kind runs on the new agent with the conversation carried over', async () => {
    const chat = await home({ chatAgent: 'claude' })
    chat.settings('codex', { model: 'gpt-6.2-sol' })
    // An automation, connector message or worker report: no pick, the host's own send.
    const { id, call } = await chat.deliver('Harbor check', { internal: true })
    expect(chat.provider()).toBe('codex')
    expect(text(call)).toContain('PELICAN-42')
    expect(text(call)).toContain('Harbor check')
    expect(chat.rig.store.getRecord(SESSION)?.options?.model).toBe('gpt-6.2-sol')
    expect(await chat.dividers()).toHaveLength(1)
    await eventually(() => expect(chat.bot().chatAgent).toBe('codex'))
    await chat.settle(id)
    // Typed on a desktop that still names the agent it showed: that is no pick, so it stays.
    chat.settings('claude')
    const typed = await chat.deliver('Typed', {
      targetSelection: { agent: 'codex' },
      carried: { model: 'gpt-6.2-sol' },
      optionsAgent: 'codex',
      fence: chat.rig.store.getConversation(SESSION)!.currentFence
    })
    expect(chat.provider()).toBe('claude')
    expect(typed.call.executionOptions?.model).toBeUndefined()
    expect(await chat.dividers()).toHaveLength(2)
    await chat.settle(typed.id)
    // Typed on the phone, which names no agent.
    chat.settings('codex')
    await chat.deliver('From the phone')
    expect(chat.provider()).toBe('codex')
  })

  it('1. a teammate’s Home switches the same way as the owner’s', async () => {
    const chat = await home({
      chatSessionId: 'owner-home',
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
    expect(botHome(chat.bot(), ALICE)).toBe(SESSION)
    chat.settings('codex')
    await chat.deliver('Hi from Alice', { internal: true, personsMessage: true })
    expect(chat.provider()).toBe('codex')
    await eventually(() =>
      expect(chat.setHome).toHaveBeenCalledWith('bot-1', ALICE, {
        sessionId: SESSION,
        agent: 'codex'
      })
    )
  })

  it('1. messages the desktop queued before a Settings change never switch the Home back', async () => {
    const chat = await home({ chatAgent: 'claude' })
    await chat.settle(await chat.rig.workingSend())
    await chat.turn('turn-2', 'running')
    const fence = chat.rig.store.getConversation(SESSION)!.currentFence
    for (const queued of ['Queued 1', 'Queued 2']) {
      const sent = chat.rig.send(queued, 'queue-if-active', {
        targetSelection: { agent: 'claude' },
        fence
      })
      expect(await sent.result).toMatchObject({ ok: true })
    }
    chat.settings('codex')
    await chat.turn('turn-2', 'completed')
    const delivered = async (queued: string) => {
      let id = ''
      await eventually(() => {
        if (
          chat.rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting'
        ) {
          chat.rig.proveOpen()
        }
        const call = chat.rig.dispatch.mock.calls.find(([c]) => text(c).includes(queued))
        expect(call).toBeDefined()
        id = call![0].clientMessageId
      })
      return id
    }
    await chat.settle(await delivered('Queued 1'))
    await delivered('Queued 2')
    expect(chat.provider()).toBe('codex')
    expect(await chat.dividers()).toHaveLength(1)
  })

  it('1. a desktop message composed before a switch committed never switches the Home back', async () => {
    const chat = await home({ chatAgent: 'claude' })
    const fence = chat.rig.store.getConversation(SESSION)!.currentFence
    chat.settings('codex')
    await chat.settle((await chat.deliver('Harbor check', { internal: true })).id)
    // Its window had not heard of the switch yet, so it still stamps Claude.
    const typed = await chat.deliver('Typed meanwhile', {
      targetSelection: { agent: 'claude' },
      fence
    })
    await chat.settle(typed.id)
    expect(chat.provider()).toBe('codex')
    expect(await chat.dividers()).toHaveLength(1)
  })

  it('2. a message during a running turn steers it at once; the switch waits for the next new turn', async () => {
    const chat = await home({ chatAgent: 'claude' })
    const running = await chat.rig.workingSend()
    await chat.settle(running)
    await chat.turn('turn-2', 'running')
    chat.settings('codex')
    const mail = chat.rig.send('Worker 1 finished', undefined, {
      internal: true,
      from: { kind: 'agent', senders: [], orchestration: null }
    })
    expect(await mail.result).toMatchObject({ ok: true })
    let steered = ''
    await eventually(() => {
      const call = chat.rig.dispatch.mock.calls.find(([c]) => text(c).includes('Worker 1 finished'))
      expect(call).toBeDefined()
      steered = call![0].clientMessageId
    })
    expect(chat.provider()).toBe('claude')
    await chat.settle(steered)
    await chat.turn('turn-2', 'completed')
    await chat.deliver('Next run', { internal: true })
    expect(chat.provider()).toBe('codex')
  })

  it('3. an agent picked in the chat stays, also when picked after a Settings change', async () => {
    const chat = await home({ chatAgent: 'claude' })
    const run = async (text: string, pick?: Bot['agent']) =>
      chat.settle(
        (
          await chat.deliver(
            text,
            pick ? { targetSelection: { agent: pick, options: {} } } : { internal: true }
          )
        ).id
      )
    await run('On Codex please', 'codex')
    await run('Harbor check')
    expect(chat.provider()).toBe('codex')
    // Settings names the agent the chat already runs, then moves back: the Home follows.
    chat.settings('codex')
    await run('Harbor check')
    chat.settings('claude')
    await run('Harbor check')
    expect(chat.provider()).toBe('claude')
    // Picked in the chat after a Settings change: it stays.
    chat.settings('gemini')
    await run('On Codex please', 'codex')
    await run('Harbor check')
    expect(chat.provider()).toBe('codex')
    // Picking the agent the Home runs after a Settings change keeps it there.
    chat.settings('claude')
    const stay = await chat.deliver('Stay on Codex', {
      targetSelection: { agent: 'codex', options: {} },
      fence: chat.rig.store.getConversation(SESSION)!.currentFence
    })
    await chat.settle(stay.id)
    await run('Harbor check')
    expect(chat.provider()).toBe('codex')
  })

  it('3. a pick made while a switch is owed stays while the bots store is still saving it', async () => {
    let saved!: () => void
    const chat = await home({ chatAgent: 'claude' }, { saving: new Promise((r) => (saved = r)) })
    chat.settings('gemini')
    await chat.deliver('On Codex please', { targetSelection: { agent: 'codex', options: {} } })
    expect(chat.provider()).toBe('codex')
    saved()
    await eventually(() => expect(chat.bot().chatAgent).toBe('gemini'))
    expect(await chat.dividers()).toHaveLength(1)
  })

  it('4. a Home that can’t switch keeps working on its agent and says why once', async () => {
    let signedIn = false
    const chat = await home(
      { chatAgent: 'claude' },
      {
        account: async (agent) => {
          if (agent === 'codex' && !signedIn) {
            throw agentSessionRefusalError(
              'agent_session_operation_invalid',
              { reason: 'notSignedIn' },
              'Codex is not signed in.'
            )
          }
          return HOMES[agent]!
        },
        installed: async (agent) => agent !== 'gemini'
      }
    )
    await chat.setPermission('ask')
    chat.settings('pi')
    const asks = await chat.deliver('Run 1', { internal: true })
    await chat.settle(asks.id)
    // The agent starting again (here with the app) still gets no second line.
    await chat.rig.restartHostProcess()
    await chat.settle((await chat.deliver('Run 2', { internal: true })).id)
    expect(chat.provider()).toBe('claude')
    expect(await chat.notices()).toEqual([
      "This chat stays on Claude: Pi can't ask before it acts and this chat asks for approval. Set this chat to Full access, or change the agent in the bot's Settings."
    ])
    // The chip reads approvals from the permission mode, so Full access shows Pi at once.
    expect(chat.rig.host.readStatusSummary(SESSION)?.owedSwitchKeptOff).toBeUndefined()
    chat.settings('gemini')
    await chat.settle((await chat.deliver('Run 3', { internal: true })).id)
    chat.settings('codex')
    await chat.settle((await chat.deliver('Run 4', { internal: true })).id)
    expect(chat.provider()).toBe('claude')
    expect((await chat.notices()).slice(1)).toEqual([
      "This chat stays on Claude: Gemini isn't installed where this chat runs. Install it, or change the agent in the bot's Settings.",
      "This chat stays on Claude: Codex isn't signed in. Sign in to it, or change the agent in the bot's Settings."
    ])
    expect(chat.bot().chatAgent).toBe('claude')
    // Published, so the composer names the agent the next message really uses.
    await eventually(() =>
      expect(chat.rig.host.readStatusSummary(SESSION)?.owedSwitchKeptOff).toBe('codex')
    )
    signedIn = true
    await chat.deliver('Run 5', { internal: true })
    expect(chat.provider()).toBe('codex')
  })

  it('5. Settings changed twice ends on the latest, before a message or while its switch is pending', async () => {
    let releaseGemini: () => void = () => {}
    const geminiReady = new Promise<void>((resolve) => {
      releaseGemini = resolve
    })
    const chat = await home(
      { chatAgent: 'claude' },
      {
        account: async (agent) => {
          if (agent === 'gemini') {
            await geminiReady
          }
          return HOMES[agent]!
        }
      }
    )
    chat.settings('codex')
    chat.settings('claude')
    const back = await chat.deliver('A to B to A', { internal: true })
    expect(chat.provider()).toBe('claude')
    await chat.settle(back.id)
    chat.settings('gemini')
    const sent = chat.rig.send('While Gemini resolves', undefined, { internal: true })
    expect(await sent.result).toMatchObject({ ok: true })
    chat.settings('pi')
    chat.settings('gemini')
    // Changed again while Claude is being stopped for the switch.
    const close = chat.rig.closeSession.getMockImplementation()!
    chat.rig.closeSession.mockImplementationOnce(async (...args) => {
      chat.settings('codex')
      return close(...args)
    })
    releaseGemini()
    await eventually(() => {
      if (
        chat.rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting'
      ) {
        chat.rig.proveOpen()
      }
      expect(chat.rig.dispatch.mock.calls.length).toBe(3)
    })
    expect(chat.provider()).toBe('codex')
    expect(await chat.dividers()).toHaveLength(1)
    // Flipped back while a message waits for the running turn: it runs on the latest setting.
    const pending = chat.rig.dispatch.mock.calls[2]![0].clientMessageId
    await chat.settle(pending)
    await chat.turn('turn-3', 'running')
    chat.settings('claude')
    const waiting = chat.rig.send('Queued', 'queue-if-active', { internal: true })
    expect(await waiting.result).toMatchObject({ ok: true, value: { queued: {} } })
    chat.settings('codex')
    await chat.turn('turn-3', 'completed')
    await eventually(() => expect(chat.rig.dispatch.mock.calls.length).toBe(4))
    expect(chat.provider()).toBe('codex')
    expect(await chat.dividers()).toHaveLength(1)
  })

  it('6. a switch owed across a restart, and a Home saved before its agent was recorded, switch next', async () => {
    const chat = await home({})
    chat.settings('codex')
    await chat.rig.restartHostProcess()
    await chat.deliver('After restart', { internal: true })
    expect(chat.provider()).toBe('codex')
    await eventually(() => expect(chat.bot().chatAgent).toBe('codex'))
  })

  it('6. a Home saved before its agent was recorded keeps an agent picked in it', async () => {
    const chat = await home({ chatAgent: 'claude' })
    await chat.settle(
      (await chat.deliver('On Codex please', { targetSelection: { agent: 'codex', options: {} } }))
        .id
    )
    await eventually(() => expect(chat.bot().chatAgent).toBe('claude'))
    await eventually(() =>
      expect(chat.rig.host.readStatusSummary(SESSION)?.agentSwitchedInChat).toBe(true)
    )
    chat.forgetHomeAgent()
    chat.settings('gemini')
    await chat.deliver('Harbor check', { internal: true })
    expect(chat.provider()).toBe('codex')
  })
})
