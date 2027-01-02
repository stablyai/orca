import { mkdtempSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NO_MOVING_BOTS } from '../move/no-moving-bots.test-fixture'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationCommandFields } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import { envelope } from '../../external-conversations/external-conversation-chat'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  HOST_TEST_NOW,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createTestParams } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-create.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../core/bot.test-fixture'
import { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-sql-store'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { busy, room, setup } from '../groups/bot-group-recovery.test-fixture'
import { botMailOwner } from '../groups/bot-group-runtime'
import {
  configureRemoteAiVaultSessionDelete,
  removeAiVaultSessionPathPermanently
} from '../../ai-vault/deletion/ai-vault-remote-delete-registry'
import { botHomeFolder } from '../workspaces/bot-home'
import { moveBotFolderToTrash } from '../workspaces/bot-home-removal'
import { stopPausedBot } from './bot-pause-stop'
import { chatPaused, releaseHeldBotMail } from './bot-paused-mail'

const CHAT = '00000000-0000-4000-8000-0000000000a1'
let dispose: (() => Promise<void>) | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await dispose?.()
  dispose = undefined
})

async function pausableChat(hasOpenDispatch = () => false) {
  const bot = makeTestBot({ folderWorkspaceId: 'pip-home', chatSessionId: CHAT })
  const db = new OrchestrationDb(':memory:')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pausing reads only the bots, the workers and the mail redrive.
  const runtime = {
    parts: {
      bots: { records: { departures: NO_MOVING_BOTS, enabled: () => true, list: () => [bot] } },
      orchestration: { getOrchestrationDb: () => db },
      mail: { structuredSessionMail: { redrive: () => {} } }
    }
  } as unknown as OrcaRuntimeService
  const rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    agent: 'claude',
    restartable: true,
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('pip-home'),
      workspaceKind: 'folder'
    },
    hostDeps: { chatPaused: (id, founding) => chatPaused(runtime, id, founding), hasOpenDispatch }
  })
  setStructuredAgentSessionHost(rig.host)
  dispose = async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
  return { bot, runtime, rig }
}

it('stops the running turn on pause and starts nothing until the bot is resumed', async () => {
  const { bot, runtime, rig } = await pausableChat()
  await rig.workingSend()
  const queued = rig.send('then this', 'queue-if-active')
  await queued.result
  expect(rig.cancelTurn).not.toHaveBeenCalled()

  bot.paused = true
  await stopPausedBot(runtime, bot)
  expect(rig.cancelTurn).toHaveBeenCalledOnce()

  const fence = rig.store.getRecord(CHAT)!.lease.runtimeFence
  const typed = rig.send('and now this', undefined, { fence })
  expect(await typed.result).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid', details: { reason: 'botPaused' } }
  })
  expect(await rig.submission(typed.id, CHAT)).toBeUndefined()
  expect(await rig.resume()).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'botPaused' } }
  })
  expect(await rig.drafts(CHAT)).toEqual([{ messageId: queued.id, state: 'waiting' }])

  const fields = agentSessionConversationCommandFields('compact')
  expect(
    await rig.host.conversationCommand(QUEUED_RIG_CALLER, {
      envelope: envelope(
        rig.host,
        { sessionId: CHAT },
        'agentSession.conversationCommand',
        fields
      )!,
      command: 'compact',
      idle: true
    })
  ).toMatchObject({ ok: false, refusal: { details: { reason: 'botPaused' } } })

  bot.paused = false
  releaseHeldBotMail(runtime, bot)
  const again = rig.send('and now this', undefined, { fence })
  expect(await again.result).toMatchObject({ ok: true })
})

it('ends the agent of a bot with a running worker before Windows gets its folder, and starts it again after a refusal', async () => {
  const { bot, runtime, rig } = await pausableChat(() => true)
  // At rest, its agent waits for the worker's report.
  await rig.settleRejected(await rig.workingSend(), 'no credit')
  bot.paused = true
  await stopPausedBot(runtime, bot)

  const userData = mkdtempSync(join(tmpdir(), 'orca-bot-worker-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', userData)
  await mkdir(botHomeFolder(bot), { recursive: true })
  const agentRuns = () => !!rig.host.collaboratorsForTests().sessions.get(CHAT)?.child
  const tries: boolean[] = []
  configureRemoteAiVaultSessionDelete({
    removePath: async () => {
      tries.push(agentRuns())
      throw new Error('EBUSY')
    }
  })
  Object.assign(runtime.parts, {
    window: { headlessServer: false },
    commands: { acquireFileWatcherRemoval: async () => ({ finish: async () => {} }) },
    stops: { stopTerminalsForWorktree: async () => ({ stopped: 0 }) }
  })
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    await expect(moveBotFolderToTrash(runtime, bot)).rejects.toThrow()
  } finally {
    Object.defineProperty(process, 'platform', platform)
    configureRemoteAiVaultSessionDelete({ removePath: removeAiVaultSessionPathPermanently })
    vi.unstubAllEnvs()
    await rm(userData, { recursive: true, force: true })
  }
  expect(tries).toEqual([true, false])

  bot.paused = false
  releaseHeldBotMail(runtime, bot)
  expect(await rig.queuePause()).toBeNull()
  await rig.workingSend({ fence: rig.store.getRecord(CHAT)!.lease.runtimeFence })
  expect(agentRuns()).toBe(true)
})

it('ends the agents of one folder, also of a chat just being attached there, and waits for no other chat', async () => {
  const { rig } = await pausableChat()
  const { sessions } = rig.host.collaboratorsForTests()
  const attach = (sessionId: string, workspaceId: string, nativeId: string) => {
    const params = hostTestAttachParams(null, {
      location: { ...HOST_TEST_LOCATION, workspaceId, workspaceKind: 'folder' as const },
      providerHandle: { kind: 'codex', threadId: nativeId },
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      }
    })
    return rig.host.attach(QUEUED_RIG_CALLER, params)
  }
  const [elsewhere, here] = ['a3', 'a4'].map((end) => `00000000-0000-4000-8000-0000000000${end}`)
  await attach(elsewhere, folderWorkspaceKey('other-home'), 'thread-elsewhere')
  const busy = Promise.withResolvers<void>()
  void rig.host.serialize(elsewhere, () => busy.promise)
  try {
    const attached = attach(here, folderWorkspaceKey('pip-home'), 'thread-here')
    // Waiting for the busy chat would never end.
    await rig.host.endAgentsIn(folderWorkspaceKey('pip-home'))
    expect(await attached).toMatchObject({ ok: true })
    expect([CHAT, here, elsewhere].map((id) => !!sessions.get(id)?.child)).toEqual([
      false,
      false,
      true
    ])
  } finally {
    busy.resolve()
  }
})

it('never ends a message sent right after Resume, however late the Stop is', async () => {
  const { bot, runtime, rig } = await pausableChat()
  await rig.workingSend()
  // Keeps the chat busy, so the Stop acts only after the bot was resumed and written to.
  const busy = Promise.withResolvers<void>()
  void rig.host.serialize(CHAT, () => busy.promise)
  bot.paused = true
  const stopped = stopPausedBot(runtime, bot)
  bot.paused = false
  releaseHeldBotMail(runtime, bot)
  const next = rig.workingSend({ fence: rig.store.getRecord(CHAT)!.lease.runtimeFence })
  busy.resolve()
  await stopped
  const id = await next
  expect(rig.cancelTurn).toHaveBeenCalledOnce()
  expect((await rig.submission(id))?.dispatchState).toBe('pending')
})

async function pausableSeat() {
  const bot = makeTestBot({ id: 'scout' })
  const other = makeTestBot({ id: 'other' })
  const group = room()
  const seat = group.members[0].sessionId
  const redrive = vi.fn()
  const { groups, store } = setup({
    bots: {
      records: { departures: NO_MOVING_BOTS, enabled: () => true, list: () => [bot, other] }
    },
    parts: { mail: { structuredSessionMail: { redrive } } }
  })
  store.put(group)
  const { runtime } = groups
  const rig = await createQueuedMessageTestRig({
    sessionId: seat,
    restartable: true,
    hostDeps: { chatPaused: (id) => chatPaused(runtime, id), assertQueuedMessageAllowed: () => {} }
  })
  setStructuredAgentSessionHost(rig.host)
  dispose = async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
  const working = await rig.workingSend()
  return { bot, other, store, seat, redrive, runtime, rig, working }
}

it("holds a group seat's posts and worker reports until Resume", async () => {
  const { bot, store, seat, redrive, runtime, rig } = await pausableSeat()
  const post = rig.send('and the ferns?', 'queue-if-active')
  await post.result
  const mail = botMailOwner(runtime)
  expect(mail.mailHeld(seat, 'run:release')).toBe(false)

  bot.paused = true
  await stopPausedBot(runtime, bot)
  expect(rig.cancelTurn).toHaveBeenCalledOnce()
  expect(mail.mailHeld(seat, 'run:release')).toBe(true)
  expect(await rig.drafts()).toEqual([{ messageId: post.id, state: 'waiting' }])

  bot.paused = false
  vi.spyOn(store, 'list').mockImplementationOnce(busy)
  releaseHeldBotMail(runtime, bot)
  expect(mail.mailHeld(seat, 'run:release')).toBe(false)
  await eventually(() => expect(redrive).toHaveBeenCalledWith(seat))
  await eventually(async () => expect(await rig.handoff(post.id)).toBeDefined())
})

it.each([
  { paused: 'no bot', busyReads: Infinity },
  { paused: 'another bot', busyReads: 3 }
])('runs a waiting group post through busy room reads with $paused paused', async (reads) => {
  const { other, store, rig, working } = await pausableSeat()
  const post = rig.send('and the ferns?', 'queue-if-active')
  await post.result
  other.paused = reads.paused === 'another bot'
  const lookup = store.memberOf.bind(store)
  let left = reads.busyReads
  vi.spyOn(store, 'memberOf').mockImplementation((id) => (left-- > 0 ? busy() : lookup(id)))
  await rig.settleRejected(working, 'no')
  await eventually(async () => expect(await rig.handoff(post.id)).toBeDefined())
})

it('stops a message whose chat is only waking up when the bot is paused', async () => {
  const { bot, runtime, rig } = await pausableChat()
  await rig.workingSend()
  await rig.stop()
  await eventually(() => expect(rig.host.loadedSessionIds()).toEqual([]))
  rig.dispatch.mockClear()
  const fence = rig.store.getRecord(CHAT)!.lease.runtimeFence
  const { id, result } = rig.send('water the plants', undefined, { fence })
  await result
  expect(rig.host.loadedSessionIds()).toEqual([])
  bot.paused = true
  await stopPausedBot(runtime, bot)
  await rig.host.collaboratorsForTests().conversationDelivery.loop.wake(CHAT)
  expect(rig.dispatch).not.toHaveBeenCalled()
  expect((await rig.submission(id))?.dispatchState).toBe('rejected')
})

it('leaves the usage-limit hold of a chat at rest, and its continue, as they were', async () => {
  const { bot, seat, runtime, rig, working } = await pausableSeat()
  await rig.settleAccepted(working, 'working')
  const { queuedMessages, reads } = rig.journal()
  const turn = { provider: 'codex', threadId: THREAD, turnId: 'limited', ordinal: 0 } as const
  const turnRow = (
    end: { state: 'running' } | { state: 'completed'; completedAt: number; outcome: 'failure' }
  ) =>
    rig.journal().appendItem(
      turn,
      {
        kind: 'turn',
        turnId: turn.turnId,
        startedAt: HOST_TEST_NOW,
        userItemId: agentJournalSubmissionKey(working),
        ...end
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await turnRow({ state: 'running' })
  await rig.send('and the ferns?', 'queue-if-active').result
  await rig.journal().appendItem(
    { provider: 'orca', clientMessageId: 'limit' },
    {
      kind: 'status',
      ...agentSessionFailureWords(
        agentSessionFailureFact('usageLimitReached', {
          usageLimit: { resetsAt: HOST_TEST_NOW + 3_600_000 }
        }),
        { surface: 'row' }
      )
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
  )
  await turnRow({ state: 'completed', completedAt: HOST_TEST_NOW, outcome: 'failure' })
  const held = await queuedMessages.pauses()
  const cut = await reads.usageLimitCut()
  expect(held).toMatchObject([{ reason: 'failed', room: 'waits' }])
  expect(cut).toBeTruthy()

  bot.paused = true
  await stopPausedBot(runtime, bot)
  bot.paused = false
  releaseHeldBotMail(runtime, bot)
  await rig.host.serialize(seat, async () => {})
  expect(await rig.journal().queuedMessages.pauses()).toEqual(held)
  expect(await rig.journal().reads.usageLimitCut()).toEqual(cut)
  expect(rig.cancelTurn).not.toHaveBeenCalled()
})

it.each([
  { saved: true, refused: false, cards: 1 },
  { saved: true, refused: true, cards: 0 },
  { saved: false, refused: false, cards: 0 }
])(
  'never runs the first message of a new chat when the pause lands as its tab opens (hold saved: $saved, refused: $refused)',
  async ({ saved, refused, cards }) => {
    const { bot, rig } = await pausableChat()
    const write = SqlAgentSessionJournal.prototype.write
    vi.spyOn(SqlAgentSessionJournal.prototype, 'write').mockImplementation(function (
      this: SqlAgentSessionJournal,
      ...args
    ) {
      return !saved && args[0].kind === 'hold-unsent'
        ? Promise.reject(new Error('disk full'))
        : write.apply(this, args)
    })
    const id = '00000000-0000-4000-8000-0000000000a2'
    const firstMessage = { clientMessageId: hostTestOperationId(), body: hostTestMessage('Water') }
    const params = {
      ...createTestParams(firstMessage, {}, id),
      location: {
        ...HOST_TEST_LOCATION,
        workspaceId: folderWorkspaceKey('pip-home'),
        workspaceKind: 'folder' as const
      }
    }
    const created = await rig.host.create(QUEUED_RIG_CALLER, params, {
      firstMessage,
      beforeDelivery: () => !refused,
      publishTab: async () => {
        bot.paused = true
      }
    })
    expect(created).toMatchObject({ ok: true })
    await rig.host.collaboratorsForTests().conversationDelivery.loop.wake(id)
    expect(await rig.drafts(id)).toHaveLength(cards)
    expect(rig.dispatch).not.toHaveBeenCalled()
    expect(await rig.submission(firstMessage.clientMessageId, id)).toMatchObject({
      dispatchState: 'rejected'
    })
  }
)

it('allows the opening prompt on a reply-only run but refuses follow-up sends and commands', async () => {
  const id = '00000000-0000-4000-8000-0000000000a9'
  const rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    agent: 'claude',
    restartable: true,
    hostDeps: { chatReplyOnly: (sessionId) => sessionId === id }
  })
  setStructuredAgentSessionHost(rig.host)
  dispose = async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }

  const firstMessage = {
    clientMessageId: hostTestOperationId(),
    body: hostTestMessage('Tidy your memory')
  }
  const created = await rig.host.create(QUEUED_RIG_CALLER, createTestParams(firstMessage, {}, id), {
    firstMessage
  })
  expect(created).toMatchObject({ ok: true })
  const fence = rig.store.getRecord(id)!.lease.runtimeFence

  const followUp = rig.send('continue', undefined, { sessionId: id, fence })
  expect(await followUp.result).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'backgroundRunReadOnly' }
    }
  })
  expect(await rig.submission(followUp.id, id)).toBeUndefined()

  const compactFields = agentSessionConversationCommandFields('compact')
  expect(
    await rig.host.conversationCommand(QUEUED_RIG_CALLER, {
      envelope: envelope(
        rig.host,
        { sessionId: id },
        'agentSession.conversationCommand',
        compactFields
      )!,
      command: 'compact',
      userSend: true
    })
  ).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'backgroundRunReadOnly' }
    }
  })

  const clearFields = agentSessionConversationCommandFields('clear')
  expect(
    await rig.host.conversationCommand(QUEUED_RIG_CALLER, {
      envelope: {
        ...envelope(rig.host, { sessionId: id }, 'agentSession.conversationCommand', clearFields)!,
        clientOperationId: hostTestOperationId()
      },
      command: 'clear',
      userSend: true
    })
  ).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'backgroundRunReadOnly' }
    }
  })

  expect(
    await rig.host.queued.queuedMessagesResume(QUEUED_RIG_CALLER, {
      envelope: {
        ...envelope(rig.host, { sessionId: id }, 'agentSession.queuedMessagesResume', {})!,
        clientOperationId: hostTestOperationId()
      }
    })
  ).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'backgroundRunReadOnly' }
    }
  })

  // Normal (non-reply-only) sessions remain unaffected.
  expect(await rig.send('normal chat').result).toMatchObject({ ok: true })
})
