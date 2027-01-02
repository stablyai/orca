import { createAutomaticSwitchNoteWriter } from '../../structured-agent-session-orca-note'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { QUEUED_RIG_CALLER } from './structured-agent-session-queued-message-rig.test-fixture'
import { readTestJournalSnapshot } from '../../../agent-session-journal/chat-reads/journal-observation.test-support'
import { structuredAgentTurnAnchors } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
  automaticSwitchMovedTurnItemIds
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { MOVED_NOTE_FIRST_NUMBER } from '../../../agent-session-journal/input-order/journal-account-move'
import {
  automaticSwitchNoteClientMessageId,
  readAutomaticSwitchNote
} from '#shared/agent-session/journal/automatic-switch-note'

const movedNoteKey = (turnItemId: string) =>
  agentJournalSubmissionKey(
    `${automaticSwitchNoteClientMessageId(turnItemId)}:${MOVED_NOTE_FIRST_NUMBER}`
  )
import { manualPickChat } from './structured-agent-session-usage-limit-manual-pick-chat.test-fixture'
import { expect, it, vi } from 'vitest'
import {
  agentSessionWriteNoticeEnglish,
  agentSessionWriteNoticeParts
} from '#shared/agent-session/failures/agent-session-refusal-notice'
import { readAgentSessionRefusalReference } from '#shared/agent-session/failures/agent-session-wire-refusals'
import {
  agentSessionRefusalFailure,
  type AgentSessionWriteKind
} from '#shared/agent-session/failures/agent-session-write-failure'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'
import { usageLimitRefusal } from '../../delivery/structured-agent-session-queued-gate'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  completeTurn,
  LIMITED,
  queueActions,
  reading,
  relaunchedChat,
  RESET,
  type Relaunched
} from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from './structured-agent-session-usage-limited-turn.test-fixture'

const limitedOnly = { send: LIMITED, resume: LIMITED }
const letThrough = { send: 'done', resume: 'done' }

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

const left = ({ current }: Relaunched, id: string, state: 'pending' | 'unknown') =>
  eventually(async () => expect((await current.submission(id))?.dispatchState).toBe(state))

const goneAgent = { probeOwner: async () => ({ outcome: 'pid-absent' as const }) }

/** A chat at its limit whose switch to the other provider waits for that provider's account. */
async function slowSwitchChat() {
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
  chat.setEnabled(false)
  return {
    chat,
    actions: queueActions(chat),
    mine: await queueActions(chat).queue('mine'),
    looksUp: () => eventually(() => expect(lookup).toBeDefined()),
    find: () => lookup!.resolve(claudeHome),
    fail: () => lookup!.reject(new Error('fixture lookup failed'))
  }
}

/** Room on the account the chat runs on now, long enough for the limit to count as over. */
async function giveRoom({ pass }: Relaunched) {
  await pass(20_000, reading(0, NOW + 20_000))
  return pass(35_000, reading(0, NOW + 35_000))
}

it.each(['fails', 'succeeds', 'is cut off by a restart'] as const)(
  "keeps the limit while another provider's account lookup %s",
  async (outcome) => {
    const { chat, actions, mine, looksUp, find, fail } = await slowSwitchChat()
    const { current, journal } = chat
    await actions.queue('mine too')
    const before = current.dispatch.mock.calls.length
    const sent = current.send('for the other provider', undefined, {
      fence: chat.fence(),
      targetSelection: { agent: 'claude' }
    })
    expect(await sent.result).toMatchObject({ ok: true })
    await looksUp()
    expect(await tryLimited(actions, mine)).toEqual(limitedOnly)
    expect(await actions.sendAll()).toBe(LIMITED)
    expect(await current.queuePause()).toBeNull()
    // A Resume that got through would have lifted this.
    expect(await journal.queuedMessages.pauses()).toMatchObject([{ reason: 'failed' }])

    if (outcome === 'succeeds') {
      find()
      await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
      expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
      expect(current.dispatch.mock.calls[before]![0].clientMessageId).toBe(sent.id)
      expect(await actions.resume()).toBe('done')
      return
    }
    let later = chat
    if (outcome === 'fails') {
      fail()
    } else {
      later = await afterCrash(chat)
    }
    // The message is back in the queue, so it holds nothing once the account has room.
    await eventually(async () => expect(await current.drafts()).toHaveLength(3))
    expect(await tryLimited(queueActions(later), mine)).toEqual(limitedOnly)
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.dispatch.mock.calls).toHaveLength(before)
    await giveRoom(later)
    expect(await queueActions(later).resume()).toBe('done')
  }
)

it("lets Resume through at the limit's own reset while the chat still waits to switch", async () => {
  const { chat, actions, looksUp } = await slowSwitchChat()
  const sent = chat.current.send('for the other provider', undefined, {
    fence: chat.fence(),
    targetSelection: { agent: 'claude' }
  })
  expect(await sent.result).toMatchObject({ ok: true })
  await looksUp()
  chat.at(59_999, null)
  expect(await actions.resume()).toBe(LIMITED)
  chat.at(60_000, null)
  expect(await actions.resume()).toBe('done')
})

it('drops the limit once a message meant for another provider is handed to this one, even if lost', async () => {
  const { chat, actions, mine, looksUp, find } = await slowSwitchChat()
  const { current, host } = chat
  const stage = { kind: 'staged-target-selection' as const, now: NOW }
  host.deps.resolveDefaultTargetSelection = () => undefined
  await current.store.updateRecord(SESSION, {
    ...stage,
    targetSelection: { agent: 'claude', changedBy: { at: NOW, via: 'settings' } }
  })
  const sent = current.send('typed', undefined, { fence: chat.fence() })
  expect(await sent.result).toMatchObject({ ok: true })
  await looksUp()
  expect((await current.submission(sent.id))?.targetSelection?.agent).toBe('claude')
  expect(await tryLimited(actions, mine)).toEqual(limitedOnly)

  // Settings goes back to the provider the chat is on, so this message never switches it.
  await current.store.updateRecord(SESSION, { ...stage, targetSelection: null })
  find()
  await eventually(async () =>
    expect((await current.submission(sent.id))?.handedOverAt).toBeDefined()
  )
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(await actions.resume()).toBe('done')

  const later = await afterCrash(chat)
  await left(chat, sent.id, 'unknown')
  expect(await tryLimited(queueActions(later), mine)).toEqual(letThrough)
})

it.each([
  ['is still on its way', 'pending', async (chat: Relaunched) => chat],
  ['is lost when the agent exits', 'unknown', afterExit],
  ['is lost when the app restarts', 'unknown', afterCrash]
] as const)('refuses nothing behind a message to this provider that %s', async (_, state, end) => {
  const chat = await relaunchedChat(RESET, goneAgent)
  chat.setEnabled(false)
  const mine = await queueActions(chat).queue('mine')
  const id = await typeUnanswered(chat)
  const later = await end(chat)
  await left(chat, id, state)
  expect(await tryLimited(queueActions(later), mine)).toEqual(letThrough)
})

it.each(["a person's own message", 'an automatic continue'] as const)(
  'refuses nothing behind %s still unanswered on a switched account',
  async (kind) => {
    const chat = await relaunchedChat()
    const actions = queueActions(chat)
    chat.setEnabled(kind === 'an automatic continue')
    const mine = await actions.queue('mine')
    const continues = await giveRoom(chat)
    if (kind === 'an automatic continue') {
      expect(continues).toHaveLength(1)
    } else {
      expect(continues).toEqual([])
      await typeUnanswered(chat)
    }
    expect(await tryLimited(actions, mine)).toEqual(letThrough)
  }
)

/** Ends a /compact at the same limit an earlier request already hit. */
async function limitCompact({ fence, journal }: Pick<Relaunched, 'fence' | 'journal'>) {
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

it('refuses nothing after a limited /compact while a message to the same provider is pending', async () => {
  const chat = await relaunchedChat()
  const actions = queueActions(chat)
  chat.setEnabled(false)
  await limitCompact(chat)
  const mine = await actions.queue('mine')
  await typeUnanswered(chat)
  expect(await tryLimited(actions, mine)).toEqual(letThrough)
})

it('tells both apps that a refused Send, Send all or Resume met the usage limit', async () => {
  const { current, journal } = await relaunchedChat()
  const context = { now: () => NOW, readStatusSummary: () => ({}) }
  const record = current.store.getRecord(SESSION)
  const refused = (await usageLimitRefusal(context, { sessionId: SESSION, journal }, record))!
  const said = (sent: unknown, write: AgentSessionWriteKind, agentName?: string) => {
    // Over the wire, then read and worded as each app does.
    const read = readAgentSessionRefusalReference(JSON.parse(JSON.stringify(sent)))!
    return agentSessionWriteNoticeEnglish(
      agentSessionWriteNoticeParts(agentSessionRefusalFailure(read), write, { agentName })
    )
  }
  // The phone's Send, then Send all and the desktop's Send, then Resume.
  for (const write of ['composer-send', 'send'] as const) {
    expect(said(refused.refusal, write, 'Codex')).toBe(
      'Your message was not sent. Codex hit its usage limit.'
    )
  }
  expect(said(refused.refusal, 'command', 'Codex')).toBe('Codex hit its usage limit.')
  expect(said(refused.refusal, 'command')).toBe('The agent hit its usage limit.')
  const olderHost = { ...refused.refusal, details: undefined }
  expect(said(olderHost, 'command', 'Codex')).toBe("The command didn't run.")
})

/** Background tasks reporting back, each in a turn the agent opened itself. */
async function appendReports(
  journal: Relaunched['journal'],
  fence: number,
  name: string,
  count: number
) {
  for (let n = 0; n < count; n++) {
    const clientMessageId = `${name}-${n}`
    const turnItemId = agentJournalSubmissionKey(clientMessageId)
    const spoke = n % 2 === 0
    await journal.appendItem(
      { provider: 'orca', clientMessageId },
      {
        kind: 'turn',
        turnId: clientMessageId,
        userItemId: turnItemId,
        state: 'completed',
        outcome: 'success',
        startedAt: NOW,
        completedAt: NOW,
        ...(spoke ? { originCallIds: ['call'] } : {})
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    if (spoke) {
      await journal.appendItem(
        { provider: 'orca', clientMessageId: `${clientMessageId}-reply` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Task done' }] },
        { fence, turnScope: { kind: 'turn', turnItemId } }
      )
    }
  }
}

it.each([
  [false, 0],
  [true, 0],
  [false, 7],
  [true, 7]
])(
  'records only accounts that worked across a second refusal (reply %s, %i reports)',
  async (worked, reports) => {
    const chat = await manualPickChat({ switchingOn: true })
    const journal = await chat.journal()
    const note = (name: string) => journal.reads.item(movedNoteKey(agentJournalSubmissionKey(name)))
    await appendReports(journal, chat.fence(), 'report-a', reports)
    const b = await continueOn(chat, 'b', 1_000)
    const second = {
      name: 'second',
      fence: chat.fence(),
      userItemId: agentJournalSubmissionKey(b),
      at: NOW + 25_000
    }
    await appendRunningTurn(journal, second)
    await chat.current.settleAccepted(b, 'second')
    expect(await note('usage-limited')).toBeFalsy()
    if (worked) {
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'reply-b' },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Working' }] },
        {
          fence: chat.fence(),
          turnScope: { kind: 'turn', turnItemId: agentJournalSubmissionKey('second') }
        }
      )
      await eventually(async () =>
        expect((await note('usage-limited'))?.body).toMatchObject({ text: 'Moved to B.' })
      )
    }
    await appendUsageLimitedTurn(journal, { ...second, resetsAt: RESET })
    await appendReports(journal, chat.fence(), 'report-b', reports)
    const c = await continueOn(chat, 'c', 40_000)
    await completeTurn(chat.current, journal, chat.fence, c, NOW + 65_000, 'third')
    await eventually(async () =>
      expect((await note(worked ? 'second' : 'usage-limited'))?.body).toMatchObject({
        text: 'Moved to C.'
      })
    )
    const { items, submissions } = await readTestJournalSnapshot(journal)
    const anchors = structuredAgentTurnAnchors(items, submissions)
    expect([...automaticSwitchMovedTurnItemIds(items, submissions, anchors, null)]).toEqual([
      'orca:usage-limited',
      'orca:second'
    ])
    if (!worked) {
      expect(await note('second')).toBeFalsy()
    }
  }
)

it('recovers a missing move after a restart and leaves a committed move alone', async () => {
  const chat = await manualPickChat({ switchingOn: true })
  const journal = await chat.journal()
  const auto = chat.host.deps.usageLimitAutoContinue!
  const label = auto.moveAccountLabel
  auto.moveAccountLabel = undefined
  await chat.pickB(1_000, false)
  await chat.pass(1_000, reading(0, NOW + 1_000))
  const [sent] = await chat.pass(21_000, reading(0, NOW + 21_000))
  await chat.ready()
  await eventually(async () =>
    expect((await chat.current.submission(sent!.clientMessageId))?.handedOverAt).toBeDefined()
  )
  await completeTurn(
    chat.current,
    journal,
    chat.fence,
    sent!.clientMessageId,
    NOW + 25_000,
    'continued'
  )
  const note = () => journal.reads.item(movedNoteKey(agentJournalSubmissionKey('usage-limited')))
  expect(await note()).toBeFalsy()
  const { sessions } = chat.host.collaboratorsForTests()
  auto.moveAccountLabel = label
  sessions.set(SESSION, sessions.get(SESSION)!)
  await eventually(async () => expect((await note())?.body).toMatchObject({ text: 'Moved to B.' }))
  const revision = (await note())!.revision
  sessions.set(SESSION, sessions.get(SESSION)!)
  await chat.pass(30_000, null)
  expect((await note())!.revision).toBe(revision)
  expect(chat.current.dispatch).toHaveBeenCalledTimes(1)
})

it.each(['Continue', 'new message', 'held message'] as const)(
  'records the move when %s wins the race with auto-continue',
  async (action) => {
    const chat = await manualPickChat({ switchingOn: true, continueOn: false })
    const journal = await chat.journal()
    const cut = (await journal.reads.usageLimitCut())!
    const { host, current, fence } = chat
    const actions = queueActions({ host, current, fence, journal })
    const held = action === 'held message' ? await actions.queue('Check the build') : undefined
    const writer = createAutomaticSwitchNoteWriter(
      chat.host,
      () => true,
      (error) => {
        throw error
      }
    )
    const home = chat.current.store.getRecord(SESSION)!.accountHome
    await chat.pickB(1_000, false, false, 'c')
    const signedOut = action === 'Continue'
    await writer.writeResult(
      {
        id: SESSION,
        cut: { ...cut, turnEndedAt: NOW },
        home,
        movedTo: 'C',
        movedFrom: 'B',
        onwardCause: signedOut ? 'signed-out' : 'quota'
      },
      'Codex',
      () => true
    )
    const note = () => journal.reads.item(movedNoteKey(cut.turnItemId))
    expect(await note()).toBeFalsy()
    let id = hostTestOperationId()
    if (held) {
      await chat.pass(1_000, reading(0, NOW + 1_000))
      expect(await actions.send(held)).toBe('done')
      const { submissions } = await readTestJournalSnapshot(journal)
      id = submissions.find(({ queuedMessageId }) => queuedMessageId === held)!.clientMessageId
    } else {
      const body = hostTestMessage(
        signedOut ? NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE : 'Check the build'
      )
      const fields = {
        body: agentSessionMessagePayload(body),
        ...(signedOut ? { usageLimitContinuationOfTurnItemId: cut.turnItemId } : {})
      }
      const result = await chat.host.send(QUEUED_RIG_CALLER, {
        envelope: chat.current.envelope(fields, 'agentSession.send', id),
        ...fields,
        body,
        userSend: true
      })
      expect(result.ok).toBe(true)
    }
    await eventually(async () =>
      expect((await chat.current.submission(id))?.handedOverAt).toBeDefined()
    )
    await completeTurn(chat.current, journal, chat.fence, id, NOW + 5_000, 'reply')
    await eventually(async () =>
      expect((await note())?.body).toMatchObject({
        text: signedOut ? "B isn't signed in. Switched to C." : 'Moved to C.'
      })
    )
    expect(chat.current.dispatch).toHaveBeenCalledTimes(1)
  }
)

type ManualPickChat = Awaited<ReturnType<typeof manualPickChat>>

const moveTexts = async (journal: Relaunched['journal']) =>
  (await readTestJournalSnapshot(journal)).items.flatMap(({ body }) =>
    body.kind === 'status' && /Moved to|Switched to/.test(body.text) ? [body.text] : []
  )

/** Switches to `account` and waits until the automatic Continue reached its process. */
async function continueOn(chat: ManualPickChat, account: string, at: number) {
  await chat.pickB(at, false, false, account)
  await chat.pass(at, reading(0, NOW + at))
  const [sent] = await chat.pass(at + 20_000, reading(0, NOW + at + 20_000))
  await chat.ready()
  await eventually(async () =>
    expect((await chat.current.submission(sent!.clientMessageId))?.handedOverAt).toBeDefined()
  )
  return sent!.clientMessageId
}

it.each([
  'an own message before the reopen',
  'a fast second switch',
  'two failed writes',
  'a failed write at its finish',
  'a subagent row came first'
] as const)('records the account that worked after %s', async (corner) => {
  const own = corner === 'an own message before the reopen'
  const chat = await manualPickChat({ switchingOn: true, continueOn: !own })
  const journal = await chat.journal()
  const { current, host, fence } = chat
  const auto = host.deps.usageLimitAutoContinue!
  const label = auto.moveAccountLabel
  if (own) {
    auto.moveAccountLabel = undefined
  }
  const append = journal.appendItem.bind(journal)
  const read = journal.reads.input.bind(journal.reads)
  let failures =
    corner === 'two failed writes' ? 2 : corner === 'a failed write at its finish' ? 1 : 0
  vi.spyOn(journal, 'appendItem').mockImplementation(async (...args) => {
    const [identity] = args
    if (
      failures &&
      identity.provider === 'orca' &&
      identity.clientMessageId.startsWith('automatic-switch:')
    ) {
      failures--
      throw new Error('disk busy')
    }
    return append(...args)
  })
  const release = Promise.withResolvers<void>()
  if (corner === 'a fast second switch') {
    vi.spyOn(journal.reads, 'input').mockImplementation(async (operation) => {
      if (operation.kind === 'account-move') {
        await release.promise
      }
      return read(operation)
    })
  }
  let first: string
  if (own) {
    await chat.pickB(1_000, false)
    const sent = current.send('Check the build')
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await current.submission(sent.id))?.handedOverAt).toBeDefined()
    )
    first = sent.id
  } else {
    first = await continueOn(chat, 'b', 1_000)
  }
  const second = { name: 'second', fence: fence(), userItemId: agentJournalSubmissionKey(first) }
  await appendRunningTurn(journal, second)
  await current.settleAccepted(first, 'second')
  const reply = (name: string) =>
    journal.appendItem(
      { provider: 'orca', clientMessageId: name },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Working' }] },
      {
        fence: fence(),
        turnScope: { kind: 'turn', turnItemId: agentJournalSubmissionKey('second') }
      }
    )
  if (corner === 'a failed write at its finish') {
    await completeTurn(current, journal, fence, first, NOW + 25_000, 'finished')
    await eventually(async () => expect(await moveTexts(journal)).toEqual(['Moved to B.']))
    return
  }
  if (corner === 'a subagent row came first') {
    const turnScope = {
      kind: 'turn',
      turnItemId: agentJournalSubmissionKey('second')
    } as const
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'child-reply' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Looking' }] },
      { fence: fence(), turnScope, agentId: 'child' }
    )
    await journal.reads.input({ kind: 'account-move' })
    expect(await moveTexts(journal)).toEqual([])
  }
  await reply('reply-1')
  if (corner === 'two failed writes') {
    await eventually(async () => {
      await reply(`reply-${hostTestOperationId()}`)
      expect(failures).toBe(0)
    })
    await reply('reply-last')
  }
  if (corner === 'a fast second switch') {
    await appendUsageLimitedTurn(journal, { ...second, at: NOW + 25_000, resetsAt: RESET })
    const next = await continueOn(chat, 'c', 40_000)
    await completeTurn(current, journal, fence, next, NOW + 65_000, 'third')
    release.resolve()
    await eventually(async () =>
      expect(await moveTexts(journal)).toEqual(['Moved to B.', 'Moved to C.'])
    )
    return
  }
  if (own) {
    await appendReports(journal, fence(), 'report-after', 1)
    expect(await moveTexts(journal)).toEqual([])
    auto.moveAccountLabel = label
    const { sessions } = host.collaboratorsForTests()
    sessions.set(SESSION, sessions.get(SESSION)!)
  }
  await eventually(async () => expect(await moveTexts(journal)).toEqual(['Moved to B.']))
})

it('records the move when background reports are what met the limits', async () => {
  const chat = await manualPickChat({ switchingOn: true })
  const journal = await chat.journal()
  const limitedReport = (name: string, at: number) =>
    appendUsageLimitedTurn(journal, {
      name,
      fence: chat.fence(),
      userItemId: agentJournalSubmissionKey(name),
      at: NOW + at,
      resetsAt: RESET
    })
  const asked = chat.current.send('Check the build')
  expect(await asked.result).toMatchObject({ ok: true })
  await completeTurn(chat.current, journal, chat.fence, asked.id, NOW + 100, 'first')
  await limitedReport('report-a', 500)
  const refused = await continueOn(chat, 'b', 1_000)
  await chat.current.settleAccepted(refused, 'second')
  await appendUsageLimitedTurn(journal, {
    name: 'second',
    fence: chat.fence(),
    userItemId: agentJournalSubmissionKey(refused),
    at: NOW + 25_000,
    resetsAt: RESET
  })
  await limitedReport('report-b', 26_000)
  const worked = await continueOn(chat, 'c', 40_000)
  await completeTurn(chat.current, journal, chat.fence, worked, NOW + 65_000, 'third')
  await eventually(async () => expect(await moveTexts(journal)).toEqual(['Moved to C.']))
  const { items, submissions } = await readTestJournalSnapshot(journal)
  const anchors = structuredAgentTurnAnchors(items, submissions)
  expect([...automaticSwitchMovedTurnItemIds(items, submissions, anchors, null)]).toEqual([
    'orca:report-a',
    'orca:second'
  ])
})

it('keeps the one line an older version filed under the second of two stops', async () => {
  const chat = await manualPickChat({ switchingOn: true })
  const journal = await chat.journal()
  const auto = chat.host.deps.usageLimitAutoContinue!
  const label = auto.moveAccountLabel
  auto.moveAccountLabel = undefined
  await appendUsageLimitedTurn(journal, {
    name: 'report',
    fence: chat.fence(),
    userItemId: agentJournalSubmissionKey('report'),
    at: NOW + 500,
    resetsAt: RESET
  })
  await journal.appendItem(
    {
      provider: 'orca',
      clientMessageId: automaticSwitchNoteClientMessageId(agentJournalSubmissionKey('report'))
    },
    { kind: 'status', text: 'Moved to B.', tone: 'notice' },
    { fence: chat.fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const worked = await continueOn(chat, 'b', 1_000)
  await completeTurn(chat.current, journal, chat.fence, worked, NOW + 25_000, 'worked')
  auto.moveAccountLabel = label
  const read = vi.spyOn(journal.reads, 'input')
  const { sessions } = chat.host.collaboratorsForTests()
  sessions.set(SESSION, sessions.get(SESSION)!)
  await eventually(async () => expect(read).toHaveBeenCalledWith({ kind: 'account-move' }))
  expect(await read.mock.results.at(-1)!.value).toMatchObject({ move: null })
  expect(await moveTexts(journal)).toEqual(['Moved to B.'])
})

it('adds no line when the newest older one already names the account that works', async () => {
  const chat = await manualPickChat({ switchingOn: true })
  const journal = await chat.journal()
  const note = automaticSwitchNoteClientMessageId(agentJournalSubmissionKey('usage-limited'))
  const older = ['Moved to B.', "B isn't signed in. Switched to C."]
  for (const [hop, text] of older.entries()) {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: hop ? `${note}:${hop}` : note },
      { kind: 'status', text, tone: 'notice' },
      { fence: chat.fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  const worked = await continueOn(chat, 'c', 1_000)
  const read = vi.spyOn(journal.reads, 'input')
  const append = vi.spyOn(journal, 'appendItem')
  await completeTurn(chat.current, journal, chat.fence, worked, NOW + 25_000, 'worked')
  await eventually(async () =>
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'account-move', turnItemId: expect.any(String) })
    )
  )
  await Promise.all(read.mock.results.map(({ value }) => value))
  await Promise.all(append.mock.results.map(({ value }) => value))
  expect(await moveTexts(journal)).toEqual(older)
})

it('folds a refused retry when only the turns after the limited one are loaded', async () => {
  const chat = await manualPickChat({ switchingOn: true })
  const journal = await chat.journal()
  const refused = await continueOn(chat, 'b', 1_000)
  await chat.current.settleAccepted(refused, 'second')
  await appendUsageLimitedTurn(journal, {
    name: 'second',
    fence: chat.fence(),
    userItemId: agentJournalSubmissionKey(refused),
    at: NOW + 25_000,
    resetsAt: RESET
  })
  const worked = await continueOn(chat, 'c', 40_000)
  await completeTurn(chat.current, journal, chat.fence, worked, NOW + 65_000, 'third')
  await eventually(async () => expect(await moveTexts(journal)).toEqual(['Moved to C.']))
  const { items, submissions } = await readTestJournalSnapshot(journal)
  const page = items.slice(
    items.findIndex(({ itemId }) => itemId === agentJournalSubmissionKey(refused))
  )
  const anchors = structuredAgentTurnAnchors(page, submissions)
  expect(anchors.has('orca:usage-limited')).toBe(false)
  expect([...automaticSwitchMovedTurnItemIds(page, submissions, anchors, null)]).toContain(
    'orca:second'
  )
})

it('keeps Moved to when an onward stay-put reason follows an earlier stay-put reason on the same cut', async () => {
  const chat = await manualPickChat({ switchingOn: true })
  const journal = await chat.journal()
  const cut = { ...(await journal.reads.usageLimitCut())!, turnEndedAt: NOW }
  const home = chat.current.store.getRecord(SESSION)!.accountHome
  const writer = createAutomaticSwitchNoteWriter(
    chat.host,
    () => true,
    (e) => {
      throw e
    }
  )
  // 1. All accounts out of usage (base reason id); 2. B works ("Moved to B."); 3. B signed out (hop 1).
  await writer.writeResult(
    { reasons: [{ cut: { id: SESSION, cut, home }, reason: 'all-cooling-down' }] },
    'Codex',
    () => true
  )
  const b = await continueOn(chat, 'b', 1_000)
  const second = agentJournalSubmissionKey('second')
  await appendRunningTurn(journal, {
    name: 'second',
    fence: chat.fence(),
    userItemId: agentJournalSubmissionKey(b),
    at: NOW + 25_000
  })
  await chat.current.settleAccepted(b, 'second')
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'reply-b' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Working' }] },
    { fence: chat.fence(), turnScope: { kind: 'turn', turnItemId: second } }
  )
  await eventually(async () => expect(await moveTexts(journal)).toEqual(['Moved to B.']))
  await writer.writeResult(
    {
      reasons: [
        {
          cut: {
            id: SESSION,
            cut,
            home,
            onward: { accountId: 'b', signedOutAt: NOW + 30_000, cause: 'signed-out' }
          },
          reason: 'no-other-account',
          onwardFrom: 'B',
          hop: 1
        }
      ]
    },
    'Codex',
    () => true
  )
  const { items } = await readTestJournalSnapshot(journal)
  const texts = items.flatMap((item) => (item.body.kind === 'status' ? [item.body.text] : []))
  expect(texts).toEqual(
    expect.arrayContaining([
      'All saved Codex accounts are out of usage. This chat will continue once one resets.',
      'Moved to B.',
      'B is signed out, and no other Codex account is ready. Sign in to B to continue.'
    ])
  )
  // Exact id parser from tag v1.4.330 (src/shared/agent-session/journal/automatic-switch-note.ts).
  const readV14330TurnItemId = (itemId: string): string | null => {
    const id = itemId.startsWith('orca:') ? parseAgentJournalItemKey(itemId) : null
    if (id?.provider !== 'orca' || !id.clientMessageId.startsWith('automatic-switch:')) {
      return null
    }
    const named = id.clientMessageId.slice('automatic-switch:'.length)
    const base = named.replace(/:[1-9]\d*$/, '')
    return named !== base && parseAgentJournalItemKey(base) !== null ? base : named
  }
  const movedItem = items.find((i) => i.body.kind === 'status' && i.body.text === 'Moved to B.')!
  expect(movedItem.itemId).toBe(movedNoteKey(cut.turnItemId))
  expect(readV14330TurnItemId(movedItem.itemId)).toBe(cut.turnItemId)
  expect(readAutomaticSwitchNote(movedItem.itemId, 'Moved to B.')).toEqual({
    turnItemId: cut.turnItemId,
    onward: true,
    move: { to: 'B' }
  })
  expect(await journal.reads.input({ kind: 'account-move' })).toMatchObject({ move: null })
  for (const codexTurn of ['codex:thread-1:turn-1:0', 'codex:thread-1:turn-1:1']) {
    const base = automaticSwitchNoteClientMessageId(codexTurn)
    for (const [key, text, onward, move] of [
      [movedNoteKey(codexTurn), 'Moved to B.', true, { to: 'B' }],
      [agentJournalSubmissionKey(base), 'All saved Codex accounts are out of usage.', false, null],
      [agentJournalSubmissionKey(`${base}:1`), 'B is signed out.', true, null]
    ] as const) {
      expect(readV14330TurnItemId(key)).toBe(codexTurn)
      expect(readAutomaticSwitchNote(key, text)).toEqual({ turnItemId: codexTurn, onward, move })
    }
  }
})
