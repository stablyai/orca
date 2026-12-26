import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  completeContinue,
  LIMITED,
  queueActions,
  reading,
  relaunchedChat,
  RESET,
  type Relaunched
} from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import {
  appendFailedTurn,
  appendUsageLimitedTurn
} from './structured-agent-session-usage-limited-turn.test-fixture'
import { usageLimitRefusal } from '../../delivery/structured-agent-session-queued-gate'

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
  const pass: Relaunched['pass'] = async (offset, next) => {
    chat.at(offset, next)
    await host.usageLimitContinue.tick()
    return (await journal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
  }
  return { ...chat, host, journal, fence, pass }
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

it('refuses queued sends behind a pending message until the time the status leaves out', async () => {
  const chat = await relaunchedChat(null)
  const { journal } = chat
  const record = chat.current.store.getRecord(SESSION)!
  const { turnItemId } = (await journal.reads.usageLimitCut())!
  await typeUnanswered(chat)
  const refusedAt = (now: number) =>
    usageLimitRefusal(
      {
        now: () => now,
        readStatusSummary: () => ({}),
        usageLimit: {
          read: () => ({ turnItemId, resetsAt: NOW, continueAt: RESET, state: 'off' })
        }
      },
      { sessionId: SESSION, journal },
      record
    )
  expect(await refusedAt(RESET - 1)).toMatchObject({ refusal: { message: LIMITED } })
  expect(await refusedAt(RESET)).toBeNull()
})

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
  'after a restart behind an unanswered message, one pass learns that the account %s',
  async (_account, at, used, answer) => {
    const chat = await relaunchedChat(RESET, goneAgent)
    chat.setEnabled(false)
    const id = await typeUnanswered(chat)
    const later = await afterCrash(chat)
    await leftUnknown(chat, id)
    expect(await later.pass(at, reading(used, NOW + at, NOW + 200_000))).toEqual([])
    expect(await queueActions(later).resume()).toBe(answer)
  }
)

it('lets Resume through with no known reset while an ordinary message is pending', async () => {
  const chat = await relaunchedChat(null)
  chat.setEnabled(false)
  await chat.pass(5_000, null)
  await typeUnanswered(chat)
  expect(await queueActions(chat).resume()).toBe('done')
})

it('learns of an account switch behind an unanswered message, and sends nothing itself', async () => {
  const chat = await relaunchedChat()
  const { host, pass } = chat
  const actions = queueActions(chat)
  const switched = host.deps.launchAccountHome
  const path = join(tmpdir(), 'orca-usage-fixture', 'a')
  // Handed over first: an idle agent on another account than the chosen one is replaced.
  await typeUnanswered(chat)
  host.deps.launchAccountHome = async () => ({ variable: 'CODEX_HOME', path })
  await pass(5_000, null)
  host.deps.launchAccountHome = switched
  chat.at(20_000, reading(0, NOW + 20_000))
  expect(await actions.resume()).toBe(LIMITED)
  // Automatic continue is on, and would send here if it saw the limit.
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  expect(await pass(45_000, reading(0, NOW + 45_000))).toEqual([])
  expect(host.readStatusSummary(SESSION)?.usageLimitContinue).toBeUndefined()
  expect(await actions.resume()).toBe('done')
})

it('looks for a hidden limit only while a message is unanswered', async () => {
  const chat = await relaunchedChat()
  const { fence, journal, pass } = chat
  chat.setEnabled(false)
  const hiddenRead = vi.spyOn(journal.reads, 'standingUsageLimitCut')
  await pass(5_000, null)
  const otherFailure = agentSessionFailureFact('providerUnavailable')
  await appendFailedTurn(journal, { fence: fence(), name: 'other-failure' }, otherFailure)
  await pass(25_000, null)
  expect(hiddenRead).not.toHaveBeenCalled()
  await typeUnanswered(chat)
  await pass(35_000, null)
  expect(hiddenRead).toHaveBeenCalledTimes(1)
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
