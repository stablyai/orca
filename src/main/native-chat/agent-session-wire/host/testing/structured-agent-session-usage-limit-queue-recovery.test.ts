import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import { OrchestrationDb } from '../../../../runtime/orchestration/db/orchestration-db'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import { projectQueuedMessageCards } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import { leaveUnfinishedWork } from './structured-agent-session-leftover-settlement.test-fixture'
import {
  readPressUsageLimit,
  usageLimitRefusal
} from '../../delivery/structured-agent-session-queued-gate'

const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

function reading(usedPercent: number, updatedAt: number, resetsAt = RESET): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: { usedPercent, windowMinutes: 10_080, resetsAt, resetDescription: null },
    updatedAt,
    error: null,
    status: 'ok'
  }
}

async function relaunchedChat(
  reset: number | null = RESET,
  rigOptions: Parameters<typeof createQueuedMessageTestRig>[0] = {}
) {
  let clock = NOW
  let enabled = true
  let homePath = join(tmpdir(), 'orca-usage-fixture', 'a')
  const nextHome = join(tmpdir(), 'orca-usage-fixture', 'b')
  const readingSource = { home: nextHome, provenance: 'fixture' }
  const settings = {}
  let limits: ProviderRateLimits | null = null
  const requested: unknown[] = []
  const accountHome = () => ({ variable: 'CODEX_HOME' as const, path: homePath })
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => (limits ? readingSource : null),
      usageReading: () => limits,
      requestUsageReading: (_provider, options) => {
        requested.push(options)
        return true
      }
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    processEnvironment: {}
  })
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    acquiredAccountHome: accountHome,
    usageLimitAutoContinue: {
      isEnabled: () => enabled,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...sources
    },
    hostDeps: {
      resolveSwitchAccountHome: async () => ({
        variable: 'CLAUDE_CONFIG_DIR',
        path: '/private-fixture/claude'
      })
    },
    ...rigOptions
  })
  rig = current
  const { host, store } = current
  host.deps.launchAccountHome = async () => accountHome()
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  const attach = (expectedFence: number) =>
    host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(expectedFence))
  const ready = () =>
    eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
  await ready()
  await store.setSessionTabVisibility(SESSION, true)
  const journal = (await host.conversation(SESSION)).journal
  const cutFence = fence()
  await appendUsageLimitedTurn(journal, { fence: cutFence, resetsAt: reset })

  const rest = () => {
    const { lifetime } = host.collaboratorsForTests()
    return host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
  }
  const relaunch = async () => {
    const previous = fence()
    await rest()
    expect(await attach(fence())).toMatchObject({ ok: true })
    await ready()
    expect(store.getRecord(SESSION)?.launchedAccount).toEqual({
      fence: fence(),
      accountHome: accountHome(),
      route: 'unknown'
    })
    expect(fence()).toBeGreaterThan(previous)
  }

  homePath = nextHome
  await relaunch()
  expect(await journal.reads.usageLimitCut()).toMatchObject({
    fence: cutFence,
    ...(reset === null ? {} : { resetsAt: reset })
  })

  return {
    current,
    fence,
    host,
    journal,
    relaunch,
    rest,
    requested,
    setEnabled: (next: boolean) => {
      enabled = next
    },
    /** Moves the clock and the account's reading without a sweep. */
    at: (offset: number, next: ProviderRateLimits | null) => {
      clock = NOW + offset
      limits = next
    },
    pass: async (offset: number, next: ProviderRateLimits | null) => {
      clock = NOW + offset
      limits = next
      await host.usageLimitContinue.tick()
      return (await journal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
    }
  }
}

type OpenChat = Pick<Relaunched, 'current' | 'journal' | 'fence'>

/** Accepts automatic continue's submission `id`, then completes its turn at `at`. */
async function completeContinue({ current, journal, fence }: OpenChat, id: string, at: number) {
  await current.settleAccepted(id, 'continued')
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'completed-continue', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'completed-continue',
      userItemId: agentJournalSubmissionKey(id),
      state: 'completed',
      outcome: 'success',
      startedAt: at,
      completedAt: at
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

it('resumes on fresh quota after a relaunch and delivers the mail held behind the failed turn', async () => {
  const { current, fence, journal, pass, rest } = await relaunchedChat()
  const mail = await current.send('check the build', 'queue-if-active', {
    internal: true,
    from: { kind: 'agent', senders: [], orchestration: null }
  }).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error('Expected mail to queue behind the failed turn')
  }
  const card = mail.value.queued.messageId
  expect(await current.queuePause()).toBeNull()
  await rest()
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])
  const sent = await pass(20_000, reading(0, NOW + 20_000))
  expect(sent).toHaveLength(1)
  const id = sent[0]!.clientMessageId
  await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
  expect(await current.handoff(card)).toBeUndefined()
  await completeContinue({ current, journal, fence }, id, NOW + 20_000)
  await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
})

type Relaunched = Awaited<ReturnType<typeof relaunchedChat>>

/** Queue mutations as any client sends them; a usage-limit refusal comes back as its message. */
function queueActions({ current, fence, host, journal }: Relaunched) {
  const envelope = (method: string, fields: Record<string, unknown> = {}) => ({
    ...current.envelope(fields, `agentSession.${method}`, hostTestOperationId()),
    expectedRuntimeFence: fence()
  })
  const outcome = async (
    result: Promise<{ ok: true } | { ok: false; refusal: { message: string } }>
  ) => {
    const settled = await result
    return settled.ok ? 'done' : settled.refusal.message
  }
  return {
    queue: async (
      text: string,
      { mail = false, run = false, agent }: { mail?: boolean; run?: boolean; agent?: 'claude' } = {}
    ) => {
      const messageId = hostTestOperationId()
      const from = { kind: 'agent' as const, senders: [], orchestration: null }
      await journal.queuedMessages.insert({
        messageId,
        body: {
          ...hostTestMessage(text),
          ...(mail ? { from } : {}),
          ...(run ? { origin: 'automation-run' as const } : {})
        },
        unattended: mail || run,
        deliveryMode: 'queue',
        ...(agent ? { targetSelection: { agent } } : {})
      })
      return messageId
    },
    stop: () => host.cancel(QUEUED_RIG_CALLER, { envelope: envelope('cancel') }),
    send: (messageId: string) =>
      outcome(
        host.queuedMessageSend(QUEUED_RIG_CALLER, {
          envelope: envelope('queuedMessageSend', { messageId }),
          messageId
        })
      ),
    sendAll: async () => {
      const reply = await host.history({ sessionId: SESSION, direction: 'tail' })
      const cards = reply.ok ? (reply.page.queuedMessages ?? []) : []
      const batch = {
        revision: cards[0]!.batchRevision!,
        // The cards the desktop shows, picked with its own projection.
        messageIds: projectQueuedMessageCards(cards, [], {
          queuePaused: reply.ok && !!reply.page.queuePause
        }).map((card) => card.messageId)
      }
      return outcome(
        host.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
          envelope: envelope('queuedMessagesSendAll', { batch }),
          batch
        })
      )
    },
    resume: () =>
      outcome(
        host.queuedMessagesResume(QUEUED_RIG_CALLER, { envelope: envelope('queuedMessagesResume') })
      )
  }
}

const LIMITED = 'This chat is at its usage limit.'

it('refuses every queued send before the reset, then one Send frees the rest', async () => {
  const chat = await relaunchedChat()
  const { current, fence, journal, pass, setEnabled } = chat
  const actions = queueActions(chat)
  setEnabled(false)
  const first = await actions.queue('first')
  const second = await actions.queue('second')
  await pass(5_000, null)
  expect(await current.queuePause()).toBeNull()
  expect(await actions.send(first)).toBe(LIMITED)
  expect(await actions.sendAll()).toBe(LIMITED)
  expect(await actions.resume()).toBe(LIMITED)

  await pass(60_000, null)
  expect(await current.queuePause()).toBeNull()
  expect(await actions.send(first)).toBe('done')
  await eventually(async () => expect((await current.handoff(first))?.handedOverAt).toBeDefined())
  expect(await current.handoff(second)).toBeUndefined()
  const id = await current.handoffId(first)
  await current.settleAccepted(id, 'freed')
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'freed', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'freed',
      userItemId: agentJournalSubmissionKey(id),
      state: 'completed',
      outcome: 'success',
      startedAt: NOW + 60_000,
      completedAt: NOW + 60_000
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await eventually(async () => expect((await current.handoff(second))?.handedOverAt).toBeDefined())
})

it('frees queued sends before the reset once the switched account has room', async () => {
  const chat = await relaunchedChat()
  const actions = queueActions(chat)
  chat.setEnabled(false)
  const card = await actions.queue('first')
  await chat.pass(5_000, null)
  expect(await actions.send(card)).toBe(LIMITED)
  await chat.pass(20_000, reading(0, NOW + 20_000))
  await eventually(async () => expect(await actions.send(card)).toBe('done'))
})

it('refuses queued sends with no reset of their own until the published continue time', async () => {
  const chat = await relaunchedChat(null)
  const { fence, journal } = chat
  const record = chat.current.store.getRecord(SESSION)!
  const { turnItemId } = (await journal.reads.usageLimitCut())!
  let published = true
  const lookUpAccount = vi.fn(async () => {})
  const otherRead = vi.spyOn(journal.reads, 'usageLimitCut')
  const limitRead = vi.spyOn(journal.reads, 'standingUsageLimitCut')
  const refusedAt = async (now: number, limitedAccount?: string, chat = () => record) => {
    const usageLimitContinue = {
      turnItemId,
      resetsAt: NOW,
      continueAt: RESET,
      limitedAccount,
      state: 'off' as const
    }
    const read = (_id: string, cut: { turnItemId: string } | null) =>
      cut?.turnItemId === turnItemId ? usageLimitContinue : undefined
    const readStatusSummary = () => (published ? { usageLimitContinue } : {})
    const context = { now: () => now, readStatusSummary, usageLimit: { read, lookUpAccount } }
    const ctx = { sessionId: SESSION, journal }
    const limit = await readPressUsageLimit(context, ctx)
    return usageLimitRefusal(context, ctx, chat(), limit)
  }
  expect(await refusedAt(RESET - 1, 'other')).toMatchObject({ refusal: { message: LIMITED } })
  expect(await refusedAt(RESET, 'other')).toBeNull()
  // The same account can still be out of quota past the reset.
  expect(await refusedAt(RESET - 1)).toMatchObject({ refusal: { message: LIMITED } })
  expect(await refusedAt(RESET)).toBeNull()
  // The chat has since moved to another provider, which that limit says nothing about.
  const switched = { ...record, providerSwitchedAtFence: fence() + 1 }
  expect(await refusedAt(RESET - 1, 'other', () => switched)).toBeNull()
  expect(limitRead).toHaveBeenCalledTimes(5)
  expect(otherRead).not.toHaveBeenCalled()
  expect(lookUpAccount).not.toHaveBeenCalled()

  // A pending message hides the limit from the status, not from the queue.
  const typed = await typeUnanswered(chat)
  published = false
  expect(await refusedAt(RESET - 1)).toMatchObject({ refusal: { message: LIMITED } })
  expect(await refusedAt(RESET)).toBeNull()

  // What changes during the account lookup decides: a switch, then an answer.
  let current = record
  lookUpAccount.mockImplementationOnce(async () => void (current = switched))
  expect(await refusedAt(RESET - 1, 'other', () => current)).toBeNull()
  lookUpAccount.mockImplementationOnce(() => completeContinue(chat, typed, NOW))
  expect(await refusedAt(RESET - 1)).toBeNull()
})

it.each(['send', 'sendAll'] as const)(
  'refuses %s for the limited provider and lets a card for another provider go',
  async (action) => {
    const chat = await relaunchedChat()
    const { current, journal } = chat
    const actions = queueActions(chat)
    chat.setEnabled(false)
    const mine = await actions.queue('for the limited provider')
    const pick = await actions.queue('for another provider', { agent: 'claude' })
    await actions.queue('for another provider too', { agent: 'claude' })
    expect(await actions.stop()).toMatchObject({ ok: true })
    expect(await actions[action](mine)).toBe(LIMITED)

    await journal.queuedMessages.withdraw([mine])
    expect(await actions[action](pick)).toBe('done')
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('claude'))
  }
)

it('refuses Resume until the reset, even with only a card for another provider waiting', async () => {
  const chat = await relaunchedChat()
  const actions = queueActions(chat)
  chat.setEnabled(false)
  await actions.queue('for another provider', { agent: 'claude' })
  expect(await actions.stop()).toMatchObject({ ok: true })
  expect(await actions.resume()).toBe(LIMITED)

  await chat.pass(60_000, null)
  expect(await actions.resume()).toBe('done')
  await eventually(() => expect(chat.current.store.getRecord(SESSION)?.provider).toBe('claude'))
})

it('sends every shown card after the reset while an automation run waits unseen', async () => {
  const chat = await relaunchedChat()
  const { dispatch } = chat.current
  const actions = queueActions(chat)
  chat.setEnabled(false)
  await actions.queue('first')
  const run = await actions.queue('nightly run', { run: true })
  await actions.queue('second')
  await chat.pass(60_000, null)
  expect(await chat.current.queuePause()).toBeNull()
  const before = dispatch.mock.calls.length
  expect(await actions.sendAll()).toBe('done')
  await eventually(() => expect(dispatch.mock.calls).toHaveLength(before + 1))
  const sent = JSON.stringify(dispatch.mock.calls[before]![0].body.blocks)
  expect(sent).toContain('first')
  expect(sent).toContain('second')
  expect(sent).not.toContain('nightly run')
  expect(await chat.journal.queuedMessages.get(run)).toMatchObject({ state: 'waiting' })
})

it('still shows a Stop pressed after the limit, behind mail the limit alone holds', async () => {
  const chat = await relaunchedChat()
  const actions = queueActions(chat)
  chat.setEnabled(false)
  await actions.queue('agent mail', { mail: true })
  await actions.queue('mine')
  expect(await chat.current.queuePause()).toBeNull()
  expect(await actions.stop()).toMatchObject({ ok: true })
  expect(await chat.current.queuePause()).toEqual({ reason: 'stopped' })
})

it('hides a released limit from the pause bar, then shows a later limited /compact as failed', async () => {
  const chat = await relaunchedChat()
  const { current, fence, journal, pass } = chat
  const actions = queueActions(chat)
  chat.setEnabled(false)
  const first = await actions.queue('first')
  await pass(65_000, reading(0, NOW + 65_000))
  await pass(80_000, reading(0, NOW + 80_000))
  await eventually(async () => expect(await journal.queuedMessages.failureHolds()).toBe(false))
  expect(await journal.reads.usageLimitCut()).toMatchObject({ resetsAt: RESET })
  expect(await current.queuePause()).toBeNull()

  expect(await actions.send(first)).toBe('done')
  await eventually(async () => expect((await current.handoff(first))?.handedOverAt).toBeDefined())
  await completeContinue(chat, await current.handoffId(first), NOW + 80_000)
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'compact-entry' },
    { ...hostTestMessage('/compact'), command: { name: 'compact' } },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await appendUsageLimitedTurn(journal, {
    fence: fence(),
    name: 'compact:limited',
    at: NOW + 80_000,
    userItemId: agentJournalSubmissionKey('compact-entry'),
    resetsAt: NOW + 200_000
  })
  await actions.queue('second')
  expect(await journal.reads.usageLimitCut()).toBeNull()
  // The earlier release still stands, yet the bar must not need the cut read for this turn.
  expect(journal.queuedMessages.releasedMailTurn).toBeDefined()
  vi.spyOn(journal.reads, 'usageLimitCut').mockRejectedValue(new Error('unneeded cut read'))
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
})

const limitedOnly = { send: LIMITED, resume: LIMITED }

/** What Send on the limited provider's card, then Resume, answer. */
const tryLimited = async (actions: ReturnType<typeof queueActions>, card: string) => ({
  send: await actions.send(card),
  resume: await actions.resume()
})

/** A message typed straight into the chat, handed over but not yet answered. */
async function typeUnanswered({ current, fence }: Relaunched, text = 'typed at the limit') {
  const sent = current.send(text, undefined, { fence: fence() })
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await current.submission(sent.id))?.handedOverAt).toBeDefined()
  )
  return sent.id
}

/** The same chat after its app died without closing. */
async function afterCrash(chat: Relaunched): Promise<Relaunched> {
  const { current } = chat
  await current.crashRestartHostFromDisk()
  const { host } = current
  // The app gives every host this hook; `relaunchedChat` set it on the first one only.
  host.deps.launchAccountHome = chat.host.deps.launchAccountHome
  const { journal } = await host.conversation(SESSION)
  const fence = () => current.store.getRecord(SESSION)!.lease.runtimeFence
  return { ...chat, host, journal, fence }
}

/** The same chat after its agent exited on its own. */
async function afterExit(chat: Relaunched): Promise<Relaunched> {
  const { fence, generation } = chat.host.collaboratorsForTests().sessions.get(SESSION)!.child!
  const ended = { type: 'ended', cause: 'unexpected-exit', reason: 'fixture' } as const
  const child = { sessionId: SESSION, fence, acquisitionGeneration: generation! }
  await chat.host.handleAdapterEvent({ ...ended, ...child })
  return chat
}

const leftUnknown = ({ current }: Relaunched, id: string) =>
  eventually(async () => expect((await current.submission(id))?.dispatchState).toBe('unknown'))

const goneAgent = { probeOwner: async () => ({ outcome: 'pid-absent' as const }) }

it.each(['fails', 'succeeds', 'is cut off by a restart'] as const)(
  "keeps the limit while another provider's account lookup %s",
  async (outcome) => {
    const claudeHome = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/private-fixture/claude' }
    let lookup: PromiseWithResolvers<typeof claudeHome> | undefined
    const chat = await relaunchedChat(RESET, {
      ...goneAgent,
      hostDeps: {
        resolveSwitchAccountHome: () => {
          lookup = Promise.withResolvers<typeof claudeHome>()
          return lookup.promise
        }
      }
    })
    const { current, journal } = chat
    const actions = queueActions(chat)
    chat.setEnabled(false)
    const mine = await actions.queue('mine')
    await actions.queue('mine too')
    const before = current.dispatch.mock.calls.length
    const sent = current.send('for the other provider', undefined, {
      fence: chat.fence(),
      targetSelection: { agent: 'claude' }
    })
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(lookup).toBeDefined())
    expect(await tryLimited(actions, mine)).toEqual(limitedOnly)
    expect(await actions.sendAll()).toBe(LIMITED)
    expect(await current.queuePause()).toBeNull()
    // A Resume that got through would have lifted this.
    expect(await journal.queuedMessages.pauses()).toMatchObject([{ reason: 'failed' }])

    if (outcome === 'succeeds') {
      lookup!.resolve(claudeHome)
      await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
      expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
      expect(current.dispatch.mock.calls[before]![0].clientMessageId).toBe(sent.id)
      expect(await actions.resume()).toBe('done')
      return
    }
    let later = chat
    if (outcome === 'fails') {
      lookup!.reject(new Error('fixture lookup failed'))
    } else {
      later = await afterCrash(chat)
    }
    await eventually(async () => expect(await current.drafts()).toHaveLength(3))
    expect(await tryLimited(queueActions(later), mine)).toEqual(limitedOnly)
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.dispatch.mock.calls).toHaveLength(before)
  }
)

it.each([
  ['the agent exits', 'failed', afterExit],
  ['the app restarts', 'restarted', afterCrash]
] as const)('keeps the limit behind a message left unanswered when %s', async (_, reason, end) => {
  const chat = await relaunchedChat(RESET, goneAgent)
  const { current } = chat
  chat.setEnabled(false)
  const mine = await queueActions(chat).queue('mine')
  const id = await typeUnanswered(chat)
  const later = await end(chat)
  await leftUnknown(chat, id)
  expect(await tryLimited(queueActions(later), mine)).toEqual(limitedOnly)

  // Nothing continues this limit by itself, so the bar must offer the way out after the reset.
  chat.at(60_000, null)
  expect(await current.queuePause()).toEqual({ reason })
  expect(await queueActions(later).resume()).toBe('done')
  await eventually(async () => expect(await current.queuePause()).toBeNull())
})

it.each([
  ['is spent past the reset', 65_000, 100, LIMITED],
  ['has room before the reset', 20_000, 0, 'done']
] as const)(
  'after a restart behind an unanswered message, asks whether the account %s',
  async (_account, at, used, answer) => {
    const chat = await relaunchedChat(RESET, goneAgent)
    chat.setEnabled(false)
    const id = await typeUnanswered(chat)
    const later = await afterCrash(chat)
    await leftUnknown(chat, id)
    chat.at(at, reading(used, NOW + at, NOW + 200_000))
    expect(await queueActions(later).resume()).toBe(answer)
  }
)

it.each([
  ['fails', () => Promise.reject(new Error('fixture lookup failed'))],
  ['never answers', () => new Promise<never>(() => {})]
] as const)('uses the reset itself when the account lookup %s', async (_how, lookup) => {
  const chat = await relaunchedChat()
  chat.setEnabled(false)
  await typeUnanswered(chat)
  chat.host.deps.launchAccountHome = lookup
  expect(await queueActions(chat).resume()).toBe(LIMITED)
  chat.at(60_000, null)
  expect(await queueActions(chat).resume()).toBe('done')
})

it('lets Resume through with no known reset while an ordinary message is pending', async () => {
  const chat = await relaunchedChat(null)
  chat.setEnabled(false)
  await chat.pass(5_000, null)
  await typeUnanswered(chat)
  expect(await queueActions(chat).resume()).toBe('done')
})

it('refuses Send when a permission question arrives during the account lookup', async () => {
  const chat = await relaunchedChat()
  chat.setEnabled(false)
  const mine = await queueActions(chat).queue('mine')
  await typeUnanswered(chat)
  chat.at(60_000, null)
  chat.host.deps.launchAccountHome = () =>
    leaveUnfinishedWork(chat.current, { prompt: true }).then(() => null)
  const answer = 'Answer the pending request before sending this message.'
  expect(await queueActions(chat).send(mine)).toBe(answer)
})

it('lets Resume through a pending message once a later answer ended the limit', async () => {
  const chat = await relaunchedChat()
  chat.setEnabled(false)
  await completeContinue(chat, await typeUnanswered(chat, 'answered'), NOW)
  await typeUnanswered(chat, 'pending')
  expect(await queueActions(chat).resume()).toBe('done')
})

it('keeps the account time a pending message hides from the status', async () => {
  const chat = await relaunchedChat()
  const { host, pass } = chat
  const actions = queueActions(chat)
  chat.setEnabled(false)
  await actions.queue('mine')
  const continueAt = () => host.readStatusSummary(SESSION)?.usageLimitContinue?.continueAt
  // The chat's new account is spent past the reset the limit itself reported.
  await pass(65_000, reading(100, NOW + 65_000, NOW + 200_000))
  await eventually(() => expect(continueAt()).toBeGreaterThan(NOW + 65_000))
  await typeUnanswered(chat)
  await eventually(() => expect(continueAt()).toBeUndefined())
  expect(await actions.resume()).toBe(LIMITED)
})

it('lets Resume through a pending message once the switched account has room', async () => {
  const chat = await relaunchedChat()
  const { host, pass } = chat
  chat.setEnabled(false)
  await pass(5_000, null)
  await pass(20_000, reading(0, NOW + 20_000))
  await eventually(() =>
    expect(host.readStatusSummary(SESSION)?.usageLimitContinue?.continueAt).toBeLessThanOrEqual(
      NOW + 20_000
    )
  )
  await typeUnanswered(chat)
  expect(await queueActions(chat).resume()).toBe('done')
})

/** Ends a /compact at the same limit an earlier request already hit. */
async function limitCompact({ fence, journal }: Relaunched) {
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'compact-entry' },
    { ...hostTestMessage('/compact'), command: { name: 'compact' } },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await appendUsageLimitedTurn(journal, {
    fence: fence(),
    name: 'compact:limited',
    userItemId: agentJournalSubmissionKey('compact-entry'),
    resetsAt: RESET
  })
}

it('refuses the limited provider after a limited /compact while a message is pending', async () => {
  const chat = await relaunchedChat()
  const actions = queueActions(chat)
  chat.setEnabled(false)
  await limitCompact(chat)
  const mine = await actions.queue('mine')
  await actions.queue('mine too')
  await typeUnanswered(chat)
  expect(await tryLimited(actions, mine)).toEqual(limitedOnly)
  expect(await actions.sendAll()).toBe(LIMITED)
})

it('holds agent mail behind a limited /compact only until a message is pending', async () => {
  const chat = await relaunchedChat()
  const { current, journal } = chat
  chat.setEnabled(false)
  await limitCompact(chat)
  const mail = await queueActions(chat).queue('agent mail', { mail: true })
  expect(await journal.queuedMessages.failureHolds()).toBe(true)
  expect(await current.handoff(mail)).toBeUndefined()
  const typed = await typeUnanswered(chat)
  expect(await journal.queuedMessages.failureHolds()).toBe(false)
  await completeContinue(chat, typed, NOW)
  await eventually(async () => expect((await current.handoff(mail))?.handedOverAt).toBeDefined())
})

function taskBrief(dispatchId = 'dispatch'): RigSendOptions {
  return {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'task', runId: 'run', taskId: 'task', dispatchId }
    }
  }
}

/** Queues a brief behind the usage-limited turn and returns its card. */
async function queuedBrief(current: QueuedMessageTestRig, dispatchId?: string): Promise<string> {
  const sent = await current.send('follow up', 'queue-if-active', taskBrief(dispatchId)).result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error('Expected the brief to queue behind the limited request')
  }
  return sent.value.queued.messageId
}

it('hands over a task brief sent after a limit nobody continues resets', async () => {
  const { current, journal, pass, setEnabled } = await relaunchedChat()
  setEnabled(false)
  await pass(65_000, reading(0, NOW + 65_000))
  await pass(80_000, reading(0, NOW + 80_000))
  expect(await journal.queuedMessages.failureHolds()).toBe(false)
  const brief = current.send('follow up', 'queue-if-active', taskBrief())
  expect(await brief.result).toMatchObject({ ok: true, value: { submission: expect.anything() } })
  await eventually(async () =>
    expect((await current.submission(brief.id))?.handedOverAt).toBeDefined()
  )
})

it('releases a waiting task brief but not a queued draft once the limit resets', async () => {
  const { current, fence, journal, pass, setEnabled } = await relaunchedChat()
  setEnabled(false)
  await journal.queuedMessages.insert({ messageId: 'draft', body: hostTestMessage('my draft') })
  const card = await queuedBrief(current)
  await pass(5_000, reading(100, NOW + 5_000))
  expect(await journal.queuedMessages.get(card)).toMatchObject({ state: 'waiting' })
  await pass(65_000, reading(0, NOW + 65_000))
  await pass(80_000, reading(0, NOW + 80_000))
  await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
  await completeContinue({ current, journal, fence }, await current.handoffId(card), NOW + 80_001)
  expect(await journal.queuedMessages.pauses()).toMatchObject([{ messageIds: ['draft'] }])
  expect(await journal.queuedMessages.get('draft')).toMatchObject({ state: 'waiting' })
})

it('never hands over a held brief whose Dispatch was stopped or abandoned', async () => {
  const { current, journal, pass, setEnabled } = await relaunchedChat()
  setEnabled(false)
  const db = new OrchestrationDb(':memory:')
  const runtime = new OrcaRuntimeService()
  runtime.setOrchestrationDb(db)
  current.host.deps.queuedAgentMessageOwed = (id, from) =>
    runtime.structuredSessionMail.owed(id, from)
  const run = db.runs.createRun({
    objective: 'x',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const heldBrief = async () => {
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'follow up',
      taskRunId: run.id,
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: 3,
      startOptions: {},
      runtimeEpoch: 'epoch'
    })
    db.workerDispatches.markWorkerStartUnknown(dispatch.id, 'turn_start_unobserved', 'queued')
    return { dispatchId: dispatch.id, card: await queuedBrief(current, dispatch.id) }
  }
  try {
    const abandoned = await heldBrief()
    const stopped = await heldBrief()
    const live = await heldBrief()
    db.workerAbandonment.abandonWorkerDispatch(abandoned.dispatchId, 'epoch')
    db.workerStops.beginWorkerStop(stopped.dispatchId, 'epoch')
    await pass(65_000, reading(0, NOW + 65_000))
    await pass(80_000, reading(0, NOW + 80_000))
    await eventually(async () =>
      expect((await current.handoff(live.card))?.handedOverAt).toBeDefined()
    )
    for (const { card } of [abandoned, stopped]) {
      expect(await journal.queuedMessages.get(card)).toMatchObject({ state: 'withdrawn' })
      expect(await current.handoff(card)).toBeUndefined()
    }
  } finally {
    db.close()
  }
})

it('discards stale quota when the chat relaunches while its account is being resolved', async () => {
  const { host, pass, relaunch } = await relaunchedChat()
  const stale = reading(0, NOW - 1)
  expect(await pass(5_000, stale)).toEqual([])
  const resolve = host.deps.launchAccountHome!
  host.deps.launchAccountHome = async (...args) => {
    host.deps.launchAccountHome = resolve
    await relaunch()
    return resolve(...args)
  }
  expect(await pass(20_000, stale)).toEqual([])
  expect(await pass(25_000, stale)).toEqual([])
  expect(await pass(30_000, reading(0, NOW + 30_000))).toEqual([])
  expect(await pass(45_000, reading(0, NOW + 45_000))).toHaveLength(1)
})

// Startup must commit ownership before this recovery race can reach journal admission.
it('refuses a continue when startup proves a new launch before the journal accepts it', async () => {
  const { current, journal, pass, rest } = await relaunchedChat()
  const { store } = current
  await rest()
  const previous = store.getRecord(SESSION)!
  const { record } = await store.reserveOwner({
    sessionId: SESSION,
    location: previous.location,
    provider: previous.provider,
    accountHome: previous.accountHome,
    expectedFence: previous.lease.runtimeFence,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'fixture' },
    spawnToken: 'next-start',
    operation: {
      callerKey: QUEUED_RIG_CALLER.callerKey,
      operationId: hostTestOperationId(),
      fingerprint: 'reserve-next-start'
    },
    now: NOW
  })
  const fence = record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId: SESSION,
    fence,
    process: { hostId: 'local', pid: 4242, processStartTimeMs: NOW, spawnToken: 'next-start' },
    now: NOW
  })
  expect(record.launchedAccount!.fence).toBeLessThan(fence)
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])

  const write = journal.write.bind(journal)
  let attempted: string | undefined
  journal.write = async (operation, prepare) => {
    if (operation.kind === 'send-admission' && operation.continuationOfTurnItemId) {
      attempted = operation.input.clientMessageId
      await store.proveOwner({
        sessionId: SESSION,
        fence,
        launchAccount: { kind: 'fresh', route: 'unknown', accountHome: previous.accountHome },
        now: NOW + 20_000
      })
    }
    return write(operation, prepare)
  }
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  expect(attempted).toBeDefined()
  expect(store.getRecord(SESSION)?.launchedAccount?.fence).toBe(fence)
  expect(await journal.reads.submission(attempted!)).toBeUndefined()
}, 90_000)
