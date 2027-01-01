// Who may have a bot's turn make or change an automation, and whom it is then for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { AutomationUpdateInput } from '#shared/automations/automation-definition'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  startedWorkIsFor,
  whomBotTurnIsFor,
  whomReadIsFor
} from '../../../../../bots/turns/bot-read-for'
import { botTurnFor, runningTurnOf } from '../../../../../bots/turns/bot-turn-for'
import { editedFor, withWhomItIsFor } from '../../automations/runs-in-caller-chat'
import { resultPlaceAskers } from '../../automations/result-place-askers'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  askedBy,
  caller,
  dispatchWorker,
  DOCS_CHAT,
  journals,
  message,
  RANGER_THREAD,
  runOf,
  serveLiveChats,
  setupBotMail,
  WORKER
} from './bot-recipient.test-fixture'

vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/hosts/bot-structured-host',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)

const OWNER = { kind: 'owner' } as const
const NOT_OWNER = { kind: 'unknown', notOwner: true } as const
const DANA: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U_DANA',
  name: 'Dana',
  workspaceId: 'T1',
  role: 'member',
  placeKind: 'public_channel'
}
const typed = { typedBy: { by: 'host' } }
const fromDana = askedBy('U_DANA', 'Dana')
const digest: AutomationBotTarget = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }

describe('an automation a turn changes', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
    serveLiveChats()
    mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, { actsFor: [OWNER] })
  })
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
  })

  /** The chat's one, running turn, opened by `body`. */
  const turn = (body: Record<string, unknown>) => {
    journals[RANGER_THREAD] = [
      message('m', body),
      message('t', { kind: 'turn', turnId: 'p', state: 'running', userItemId: 'm' })
    ]
  }

  const NOT_YOURS =
    'Only the owner, or somebody with full access, can change this automation. I can make one of your own.'
  const command = { command: 'date', timeoutSeconds: 5 }
  const danas = { ...digest, isFor: DANA }
  const make = (precheck?: typeof command) =>
    withWhomItIsFor({ runtime: mail.runtime }, RANGER_THREAD, digest, precheck)
  const edit = (bot?: AutomationBotTarget, updates: AutomationUpdateInput = { prompt: 'New' }) =>
    editedFor({ runtime: mail.runtime }, RANGER_THREAD, { bot, prompt: 'Old' }, updates)
  /** Orca keeps a chat's first record, so another replaces it here. */
  const chatIs = (asker: BotRequestAsker) =>
    mail.db.db
      .prepare('UPDATE bot_conversation_acts_for SET acts_for = ? WHERE session_id = ?')
      .run(JSON.stringify([asker]), RANGER_THREAD)
  /** The running turn, which `joins` joined. */
  const joined = (opens: Record<string, unknown>, joins: Record<string, unknown>) => {
    turn(opens)
    const both = { ...message('m2', joins), turnScope: { kind: 'turn', turnItemId: 't' } as const }
    journals[RANGER_THREAD]!.push(both)
  }
  const whatItDoes: AutomationUpdateInput[] = [
    { prompt: 'New' },
    { on: [] },
    { precheck: null },
    { bot: { ...digest, botId: 'docs' } },
    { bot: { ...digest, resultsTo: { channel: 'C9' } } },
    { agentId: 'claude' }
  ]

  it('lets someone who may only ask change none but their own, and only when one runs', async () => {
    turn(fromDana)
    for (const updates of whatItDoes) {
      for (const bot of [digest, { ...digest, home: 'acct-sol' }, undefined]) {
        await expect(edit(bot, updates)).rejects.toThrow(NOT_YOURS)
      }
      const elis = { ...digest, isFor: { ...DANA, userId: 'U_ELI' } }
      await expect(edit(elis, updates)).rejects.toThrow(NOT_YOURS)
      expect(await edit(danas, updates)).toEqual({})
    }
    for (const updates of [{ enabled: false }, { name: 'News' }, { rrule: 'FREQ=WEEKLY' }]) {
      expect(await edit(digest, updates)).toEqual({})
    }
    // Theirs in Orca too, by their linked account.
    turn({ ...fromDana, asker: { ...fromDana.asker, userId: 'U_SOL', viaAccount: 'acct-sol' } })
    expect(await edit({ ...digest, home: 'acct-sol' })).toEqual({})
    // A check command runs as the owner.
    turn(fromDana)
    await expect(make(command)).rejects.toThrow('can add a check command.')
    await expect(edit(danas, { precheck: command })).rejects.toThrow('can add a check command.')
    expect((await make()).isFor).toMatchObject({ userId: 'U_DANA' })
  })

  it('goes by who opened the turn, whoever joins it and whomever’s chat it is', async () => {
    const eli = askedBy('U_ELI', 'Eli')
    const owned = { typedBy: { by: 'device', deviceId: 'd', own: true } }
    const goesOn = { origin: 'restart-continuation' }
    for (const chat of [OWNER, DANA]) {
      chatIs(chat)
      for (const [opens, joins, isDanas] of [
        [typed, fromDana, false],
        [owned, fromDana, false],
        [fromDana, typed, true],
        [fromDana, eli, true],
        // Someone unknown, as before.
        [{ typedBy: { by: 'device', deviceId: 'd', own: false } }, fromDana, false],
        [{}, fromDana, false]
      ] as const) {
        for (const continued of [false, true]) {
          joined(opens, joins)
          if (continued) {
            journals[RANGER_THREAD]!.push(
              message('m3', goesOn),
              message('t3', { kind: 'turn', turnId: 'p3', state: 'running', userItemId: 'm3' })
            )
          }
          expect((await make()).isFor).toEqual(
            isDanas ? expect.objectContaining({ userId: 'U_DANA' }) : undefined
          )
          const change = edit(digest)
          await (isDanas ? expect(change).rejects.toThrow(NOT_YOURS) : change)
        }
      }
    }
  })

  it('lets the owner, and who counts as them, change any, and makes what they rewrite theirs', async () => {
    const rowan = { ...fromDana.asker, userId: 'U_ROWAN', viaAccount: 'acct-rowan' }
    const { shareRoles } = mail.runtime.parts.bots.records
    vi.spyOn(shareRoles, 'accessOf').mockImplementation(({ accountId }) =>
      accountId === 'acct-rowan' ? 'full' : 'none'
    )
    const byRowan = { origin: 'connector', asker: rowan }
    const owners = { bot: { ...digest, isFor: OWNER } }
    for (const opens of [
      () => turn(typed),
      () => turn(askedBy('U_OWNER', 'Maya', 'owner')),
      () => turn(byRowan),
      () => joined(typed, byRowan)
    ]) {
      opens()
      expect((await make(command)).isFor).toBeUndefined()
      for (const updates of whatItDoes) {
        expect(await edit(digest, updates)).toEqual({})
        expect(await edit(danas, updates)).toEqual('prompt' in updates ? owners : {})
      }
      expect(await edit(danas, { prompt: 'Old' })).toEqual({})
      // A check command there is an owner's too, so it stays.
      expect(await edit(danas, { prompt: 'New', precheck: command })).toEqual(owners)
    }
    // What they had made before stays theirs.
    turn(byRowan)
    const rowans = { ...digest, isFor: { ...DANA, userId: 'U_ROWAN', viaAccount: 'acct-rowan' } }
    expect(await edit(rowans)).toEqual({ bot: rowans })
    // Moving one takes full access to the bot it goes to as well.
    vi.mocked(shareRoles.accessOf).mockImplementation(({ botId }) =>
      botId === 'ranger' ? 'full' : 'none'
    )
    turn(byRowan)
    const moved = { bot: { ...digest, botId: 'docs' } }
    await expect(edit(digest, moved)).rejects.toThrow(NOT_YOURS)
    expect(await edit({ ...digest, home: 'acct-rowan' }, moved)).toEqual({})
    const checked = edit({ ...digest, home: 'acct-rowan' }, { ...moved, precheck: command })
    await expect(checked).rejects.toThrow('can add a check command.')
    // There it is marked too, once others had a part in the change.
    joined(byRowan, fromDana)
    const mixed = await edit({ ...digest, home: 'acct-rowan' }, { ...moved, prompt: 'New' })
    expect(mixed.bot).toMatchObject({ botId: 'docs', isFor: { userId: 'U_ROWAN', relayed: true } })
    // In a chat someone else started too.
    chatIs(DANA)
    turn(typed)
    expect((await make()).isFor).toBeUndefined()
    // A message from before Orca kept who typed it is the owner's in the owner's chat.
    chatIs(OWNER)
    turn({})
    expect((await make()).isFor).toBeUndefined()
    expect(await edit(digest)).toEqual({})
  })

  it('saves nothing when it cannot be read whom a turn is for', async () => {
    turn(typed)
    vi.spyOn(mail.runtime.parts.orchestration, 'getOrchestrationDb').mockImplementation(() => {
      throw new Error('unreadable')
    })
    const context = { runtime: mail.runtime }
    const refused = 'changed nothing'
    await expect(withWhomItIsFor(context, RANGER_THREAD, digest)).rejects.toThrow(refused)
    await expect(
      editedFor(context, RANGER_THREAD, { bot: digest, prompt: 'Old' }, { prompt: 'New' })
    ).rejects.toThrow(refused)
    // A pause needs no answer.
    const pause: AutomationUpdateInput = { enabled: false }
    expect(await editedFor(context, RANGER_THREAD, { bot: digest }, pause)).toEqual({})
  })

  it('judges whom an automation is for by the access to its own bot', async () => {
    const sol = { ...fromDana.asker, userId: 'U_SOL', viaAccount: 'acct-sol' }
    const { shareRoles } = mail.runtime.parts.bots.records
    vi.spyOn(shareRoles, 'accessOf').mockImplementation(({ botId }) =>
      botId === 'ranger' ? 'full' : 'none'
    )
    turn({ origin: 'connector', asker: sol })
    const made = async (botId: string) =>
      (await withWhomItIsFor({ runtime: mail.runtime }, RANGER_THREAD, { ...digest, botId })).isFor
    expect(await made('ranger')).toBeUndefined()
    expect(await made('docs')).toMatchObject({ userId: 'U_SOL' })
  })

  it('lets no run for somebody else join a turn', () => {
    const inChat: AutomationBotTarget = { ...digest, runsIn: 'chat' }
    expect(runOf(inChat).automationRun?.sharesTurn).toBe(true)
    expect(runOf({ ...inChat, isFor: DANA }).automationRun?.sharesTurn).toBeUndefined()
  })

  it('reads for whom a run is, and posts as the owner', async () => {
    const reads = () => whomReadIsFor(mail.runtime, 'ranger', RANGER_THREAD, RANGER_THREAD)
    for (const [isFor, said] of [
      [DANA, { turnFor: 'someone_else', person: { userId: 'U_DANA' } }],
      [NOT_OWNER, { turnFor: 'someone_else', whom: NOT_OWNER }],
      [undefined, { turnFor: 'owner' }]
    ] as const) {
      turn(runOf({ ...digest, ...(isFor ? { isFor } : {}) }))
      expect(await reads()).toMatchObject(said)
      const posts = await botTurnFor(mail.runtime, RANGER_THREAD, 'host')
      expect(posts).toBe('owner')
    }
    // Once its person has full access, it reads as the owner.
    vi.spyOn(mail.runtime.parts.bots.records.shareRoles, 'accessOf').mockReturnValue('full')
    turn(runOf({ ...digest, isFor: { ...DANA, viaAccount: 'acct-dana' } }))
    expect(await reads()).toMatchObject({ turnFor: 'owner' })
  })

  it('brings no permission of whoever opened the turn when others wrote in it too', async () => {
    const eli = askedBy('U_ELI', 'Eli')
    const sol = {
      ...fromDana,
      asker: { ...fromDana.asker, userId: 'U_SOL', viaAccount: 'acct-sol' }
    }
    const theirs = { ...digest, home: 'acct-sol' }
    const madeAs = (target: AutomationBotTarget) =>
      withWhomItIsFor({ runtime: mail.runtime }, RANGER_THREAD, target)
    const named = async () =>
      (await whomReadIsFor(mail.runtime, 'ranger', RANGER_THREAD, RANGER_THREAD)).person
    for (const [opens, target, id] of [
      [fromDana, digest, 'U_DANA'],
      [sol, theirs, 'U_SOL'],
      // A teammate who joins gives it their home, not their permission.
      [fromDana, theirs, 'U_DANA']
    ] as const) {
      joined(opens, eli)
      const shared = await madeAs(target)
      expect(shared.isFor).toMatchObject({ userId: id, relayed: true })
      turn(runOf(shared))
      expect(await named()).toBeUndefined()
      turn(opens)
      turn(runOf(await madeAs(target)))
      expect(await named()).toMatchObject({ kind: 'person' })
    }
  })

  it('keeps to the limits of people who may only ask when a request is for several', async () => {
    mail.db.botConversationActsFor.recordBotConversationActsFor(DOCS_CHAT, { actsFor: [OWNER] })
    turn({ ...fromDana, carriedAskers: [askedBy('U_ELI', 'Eli').asker] })
    const { message: request } = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      type: 'question'
    })
    const orchestration = { message: 'mail-notice', messages: [{ messageId: request.id }] }
    journals[DOCS_CHAT] = [
      message('d', { from: { sessionId: RANGER_THREAD, orchestration } }),
      message('dt', { kind: 'turn', turnId: 'd', state: 'running', userItemId: 'd' })
    ]
    const docs = { ...digest, botId: 'docs' }
    const made = await withWhomItIsFor({ runtime: mail.runtime }, DOCS_CHAT, docs)
    expect(made.isFor).toMatchObject({ userId: 'U_DANA', relayed: true })
    const change = (bot: AutomationBotTarget) =>
      editedFor({ runtime: mail.runtime }, DOCS_CHAT, { bot, prompt: 'Old' }, { prompt: 'New' })
    await expect(change(docs)).rejects.toThrow('Only the owner')
    expect(await change(made)).toEqual({ bot: made })
  })

  /** A helper outside the bot's home, at a task for `people`; its report's id. */
  const helperOf = (people: readonly BotRequestAsker[]) => {
    mail.db.db.prepare("UPDATE dispatch_contexts SET status = 'completed'").run()
    const { id: dispatchId } = dispatchWorker(mail.db)
    mail.db.db
      .prepare('UPDATE dispatch_contexts SET acts_for = ? WHERE id = ?')
      .run(JSON.stringify(people), dispatchId)
    return mail.db.messages.insertMessage({
      from: `orca_session_id:${WORKER}`,
      to: `orca_session_id:${RANGER_THREAD}`,
      subject: 'done',
      type: 'worker_done',
      payload: JSON.stringify({ dispatchId })
    }).id
  }

  it('keeps a helper of several people from doing what only the owner may', async () => {
    turn({ ...fromDana, carriedAskers: [askedBy('U_ELI', 'Eli').asker] })
    const people = await startedWorkIsFor(mail.runtime, RANGER_THREAD)
    expect(people).toMatchObject([{ userId: 'U_DANA', relayed: true, asked: true }, NOT_OWNER])
    helperOf(people!)
    const made = (precheck?: typeof command) =>
      withWhomItIsFor({ runtime: mail.runtime }, WORKER, digest, precheck)
    expect((await made()).isFor).toMatchObject({ userId: 'U_DANA', relayed: true })
    await expect(made(command)).rejects.toThrow('can add a check command.')
    const change = editedFor({ runtime: mail.runtime }, WORKER, { bot: digest }, { prompt: 'New' })
    await expect(change).rejects.toThrow(NOT_YOURS)
  })

  it('says a report beside unknown mail isn’t the owner’s only when somebody else is in it', async () => {
    for (const [people, whom] of [
      [[{ kind: 'unknown' }], { kind: 'unknown' }],
      [[NOT_OWNER], NOT_OWNER],
      [[DANA], NOT_OWNER],
      [[OWNER], OWNER]
    ] as const) {
      const messages = [helperOf(people), 'msg_unknown'].map((messageId) => ({ messageId }))
      journals[RANGER_THREAD] = [
        message('m0', typed),
        message('t0', { kind: 'turn', turnId: 'p0', state: 'completed', userItemId: 'm0' }),
        message('m', {
          from: { sessionId: WORKER, orchestration: { message: 'mail-notice', messages } }
        }),
        message('t', { kind: 'turn', turnId: 'p', state: 'running', userItemId: 'm' })
      ]
      const running = await runningTurnOf(mail.runtime, RANGER_THREAD)
      expect(whomBotTurnIsFor(mail.runtime, 'ranger', running)).toEqual(whom)
    }
  })

  it('refuses a run for somebody Orca can’t name what only the owner may do', async () => {
    turn(runOf({ ...digest, isFor: NOT_OWNER }))
    expect((await make()).isFor).toEqual(NOT_OWNER)
    await expect(make(command)).rejects.toThrow('can add a check command.')
    for (const updates of whatItDoes) {
      await expect(edit(digest, updates)).rejects.toThrow(NOT_YOURS)
    }
  })

  it('checks a result place for whoever a run was made for, beside whom it posts as', async () => {
    const place = { ...digest, resultsTo: { channel: 'C9' } }
    const placeFor = () =>
      resultPlaceAskers(
        { runtime: mail.runtime, orchestrationCaller: caller(RANGER_THREAD) },
        RANGER_THREAD,
        place
      )
    turn(runOf(danas))
    expect((await placeFor()).askers).toContainEqual(expect.objectContaining({ userId: 'U_DANA' }))
    for (const owners of [runOf(digest), typed]) {
      turn(owners)
      expect(await placeFor()).toEqual({})
    }
  })
})
