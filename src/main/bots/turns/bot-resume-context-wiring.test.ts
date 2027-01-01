// End-to-end bot turn context persistence across idle eviction, compaction, Orca restart, and firstRun.
import {
  BOT_WORK_CHOICE_DEFAULTS,
  type BotWorkChoices
} from '#shared/bots/settings/bot-work-choices'
import { mkdirSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  claudeRow,
  claudeTurn,
  TEST_PROVIDER
} from '../../claude/transcripts/claude-at-rest-history.test-fixture'
import { catchUpClaudeTranscript } from '../../claude/transcripts/claude-transcript-catch-up'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { BOT_MEMORY_SEED_INTRO } from '#shared/bot-memory-lines'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { AgentSessionRewindRecord } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { claudeToolBody } from '../../claude/structured/journal/claude-structured-item-translation'
import { claudeCompactionRow } from '../../claude/structured/journal/claude-journal-compactions'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { structuredAgentSessionHandingOver } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-handing-over'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { subscribeTurnContextFeeds } from '../../runtime/agent-session/installation/structured-agent-session-turn-context-feeds'
import { deliver, type BotChatSender } from '../chats/bot-chat-delivery'
import { botFirstRun } from './bot-first-run'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { createBotMemoryRecord } from '../soul-memory/bot-memory-record'
import { botSessionInstructions } from '../chats/bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'

const HOME_ID = 'pip-home'
const BOT_ID = 'bot-pip'
const SOUL_V1 = '# Pip\n\nKeep status updates to three lines.\n'
const SOUL_V2 = '# Pip\n\nInclude the deploy SHA in every update.\n'
const MEMORY_V1 = '- 2026-11-01 canary runs on Tuesdays\n'
const MEMORY_HEAD = `# Memory\n\n${BOT_MEMORY_SEED_INTRO}\n\n`
const MEMORY_LONG = `${MEMORY_V1}- 2026-10-02 the team meets at ten\n- 2026-10-01 docs live in the wiki\n`
const RECENT_DIGEST = {
  text: '[Orca: your other chats active in the last 48 h]\nchat-tango  "Release check"',
  key: 'digest-v1'
}

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const sentText = (message: AgentJournalMessageItem): string =>
  message.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')

/** Wire real botSessionInstructions + createBotTurnContext + StructuredAgentSessionHost together. */
async function setupWiredBotChat(options?: {
  soul?: string
  memory?: string
  retainedPrompt?: 'launched' | 'kept'
  /** False: the agent starts and Orca never hears that it did. */
  answers?: () => boolean
  firstRun?: boolean
  legacyNoKeys?: boolean
  onStoppedRequest?: () => void
  lists?: Parameters<typeof createBotTurnContext>[6]
  turnEndWaitMs?: number
  beforeTurnEndRead?: (turnId: string) => Promise<void>
}) {
  const soul = options?.soul ?? SOUL_V1
  let botState: {
    id: string
    name: string
    agent: 'claude'
    folderWorkspaceId: string
    chatSessionId: string
    firstRun?: true
    choices: BotWorkChoices
  } = {
    choices: BOT_WORK_CHOICE_DEFAULTS,
    id: BOT_ID,
    name: 'Pip',
    agent: 'claude',
    folderWorkspaceId: HOME_ID,
    chatSessionId: SESSION,
    ...(options?.firstRun ? { firstRun: true } : {})
  }
  let memoryRecord = createBotMemoryRecord(localBotHomeFilesystem)
  const makeTurnContext = () => {
    memoryRecord = createBotMemoryRecord(localBotHomeFilesystem)
    return createBotTurnContext(
      localBotHomeFilesystem,
      botFirstRun(
        () => botState,
        async () => {
          botState = { ...botState, firstRun: undefined }
        }
      ),
      undefined,
      undefined,
      memoryRecord,
      undefined,
      options?.lists ?? (async () => ({ chats: RECENT_DIGEST })),
      undefined,
      () => botState,
      options?.turnEndWaitMs
    )
  }
  let turnContext = makeTurnContext()
  let homeDir = ''
  let turnSeq = 0
  const endedTurns = new Set<string>()
  let lastCompletedTurn: string | null = null
  let now = HOST_TEST_NOW
  const planOrigins: string[] = []
  const launchUpdateOrigins: string[] = []

  const location = {
    ...HOST_TEST_LOCATION,
    workspaceId: folderWorkspaceKey(HOME_ID),
    workspaceKind: 'folder' as const
  }
  const launchedOnAcquire = async () => {
    if (!homeDir) {
      return
    }
    const record = rig?.store.getRecord(SESSION)
    await botSessionInstructions(
      turnContext,
      [botState],
      record
        ? { ...record, instructionsEachStart: false }
        : {
            sessionId: SESSION,
            provider: 'claude',
            location,
            providerHandleChain: [],
            instructionsEachStart: false
          },
      homeDir
    )
  }

  const wiredTurnContext = {
    plan: (...args: Parameters<typeof turnContext.plan>) => {
      planOrigins.push(args[1].origin ?? 'user')
      return turnContext.plan(...args)
    },
    launchUpdate: (...args: Parameters<NonNullable<typeof turnContext.launchUpdate>>) => {
      launchUpdateOrigins.push(args[1].origin ?? 'user')
      return turnContext.launchUpdate?.(...args) ?? Promise.resolve(null)
    },
    launchedInstructions: (id: string) => turnContext.launchedInstructions?.(id) ?? null,
    openedInstructions: (...args: Parameters<NonNullable<typeof turnContext.openedInstructions>>) =>
      turnContext.openedInstructions?.(...args),
    compacted: (...args: Parameters<NonNullable<typeof turnContext.compacted>>) =>
      turnContext.compacted?.(...args),
    providerDisconnected: (id: string) => turnContext.providerDisconnected?.(id),
    unrun: (id: string, messageId: string) => turnContext.unrun?.(id, messageId),
    compactionGeneration: (id: string) => turnContext.compactionGeneration?.(id) ?? 0,
    handedOver: (id: string, msg: AgentJournalMessageItem) => turnContext.handedOver?.(id, msg),
    turnRunning: (id: string) => turnContext.turnRunning?.(id),
    turnEnded: (...args: Parameters<NonNullable<typeof turnContext.turnEnded>>) => {
      const [sessionId, turnId, readItems, ...rest] = args
      endedTurns.add(turnId)
      const wrappedRead: typeof readItems = options?.beforeTurnEndRead
        ? async (since) => {
            await options.beforeTurnEndRead?.(turnId)
            return readItems(since)
          }
        : readItems
      turnContext.turnEnded?.(sessionId, turnId, wrappedRead, ...rest)
    },
    turnReplied: (...args: Parameters<NonNullable<typeof turnContext.turnReplied>>) =>
      turnContext.turnReplied?.(...args)
  }

  const wireFeeds = () =>
    subscribeTurnContextFeeds(
      rig!.host,
      wiredTurnContext,
      (sessionId, clientMessageId, body) =>
        writeStructuredAgentSessionOrcaNote(rig!.host, sessionId, clientMessageId, body),
      (sessionId, keys) =>
        void rig!.store.updateRecord(sessionId, { kind: 'bot-context-keys', keys }).catch(() => {})
    )

  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    linksOnOpen: true,
    idleSweep: { intervalMs: 3_600_000, idleMs: () => 30 * 60_000 },
    now: () => now,
    location,
    attach: { providerHandle: undefined },
    beforeAttach: (_host, root) => {
      homeDir = join(root, 'pip-home')
      mkdirSync(homeDir, { recursive: true })
      writeFileSync(join(homeDir, 'SOUL.md'), soul)
      writeFileSync(join(homeDir, 'MEMORY.md'), options?.memory ?? MEMORY_V1)
    },
    hostDeps: {
      turnContext: wiredTurnContext
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      open: async (input) => ({
        ...(await (options?.answers?.() === false
          ? new Promise<never>(() => {})
          : scripted.open(input))),
        ...(options?.retainedPrompt === 'launched' && {
          promptAfterCompaction: 'opening-or-launch' as const
        })
      }),
      awaitStoppedRequestEnd: async () => options?.onStoppedRequest?.(),
      acquire: async (input) => {
        await launchedOnAcquire()
        return scripted.acquire(input)
      }
    })
  })
  wireFeeds()

  const completeTurn = async (
    sendId: string,
    duringTurn?: (turnId: string) => Promise<void>
  ): Promise<void> => {
    turnSeq += 1
    const turnId = `turn-${turnSeq}`
    // The scripted dispatch starts before the host offers the message and records its context.
    const handover = structuredAgentSessionHandingOver(rig!.journal()).get(sendId)
    await handover?.input?.finalization.completion
    await rig!.settleAccepted(sendId, turnId)
    rig!
      .providerEvents()
      .appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-open` },
        { kind: 'turn', turnId, state: 'running', userItemId: `orca:${sendId}` },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    rig!.providerEvents().publish()
    await rig!.host.flushStreamedEvents(SESSION)
    // A chat first seen after its turn ended takes that end for old and never tells it.
    await rig!.host.collaboratorsForTests().clientDelivery.reobserveTurnEnd(SESSION)
    await duringTurn?.(turnId)
    rig!
      .providerEvents()
      .appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    rig!.providerEvents().appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-open` },
      {
        kind: 'turn',
        turnId,
        state: 'completed',
        outcome: 'success',
        userItemId: `orca:${sendId}`
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    rig!.providerEvents().publish()
    await rig!.host.flushStreamedEvents(SESSION)
    lastCompletedTurn = turnId
  }

  // A turn's end still reads and may rewrite MEMORY.md after its reply is saved.
  const memoryIdle = async () => {
    await eventually(() =>
      expect(lastCompletedTurn === null || endedTurns.has(lastCompletedTurn)).toBe(true)
    )
    await memoryRecord.after(BOT_ID, async () => undefined)
  }

  const sendAndComplete = async (
    body: AgentJournalMessageItem,
    {
      internal = false,
      refused = false,
      duringTurn
    }: {
      internal?: boolean
      refused?: boolean
      duringTurn?: (turnId: string) => Promise<void>
    } = {}
  ): Promise<string> => {
    const beforeDispatches = rig!.dispatch.mock.calls.length
    const sendId = hostTestOperationId()
    const fence = rig!.store.getRecord(SESSION)!.lease.runtimeFence
    const fields = { body: agentSessionMessagePayload(body) }
    const env = rig!.envelope(fields, 'agentSession.send', sendId)
    const sent = await rig!.host.send(QUEUED_RIG_CALLER, {
      envelope: { ...env, expectedRuntimeFence: fence },
      body,
      ...(internal ? {} : { userSend: true as const })
    })
    if (!sent.ok) {
      throw new Error(`send refused: ${JSON.stringify(sent)}`)
    }
    await eventually(() => expect(rig!.dispatch.mock.calls.length).toBe(beforeDispatches + 1))
    const dispatched = rig!.dispatch.mock.calls.at(-1)?.[0]
    if (refused) {
      const { runtimeState } = rig!.host.collaboratorsForTests()
      await eventually(() => expect(runtimeState.hasDeliveryWork(SESSION)).toBe(false))
    } else {
      await completeTurn(sendId, duringTurn)
    }
    return dispatched ? sentText(dispatched.body) : ''
  }

  const deliverAndComplete = async (text: string, from?: BotChatSender): Promise<string> => {
    const beforeDispatches = rig!.dispatch.mock.calls.length
    const delivered = deliver(rig!.host, rig!.host, BOT_ID, SESSION, text, from)
    await eventually(() => expect(rig!.dispatch.mock.calls.length).toBe(beforeDispatches + 1))
    const dispatched = rig!.dispatch.mock.calls.at(-1)?.[0]
    await completeTurn(dispatched!.clientMessageId)
    await delivered
    return dispatched ? sentText(dispatched.body) : ''
  }

  const idleEvict = async () => {
    const { runtimeState, lifetime, sessions } = rig!.host.collaboratorsForTests()
    // The sweep keeps an agent whose last message is still being filed, after its reply and receipt.
    await eventually(() => expect(runtimeState.hasDeliveryWork(SESSION)).toBe(false))
    now += 31 * 60_000
    await lifetime.idleSweep.tick()
    await eventually(() => expect(sessions.get(SESSION)?.child).toBeUndefined())
  }

  const restartOrca = async () => {
    await rig!.crashRestartHostFromDisk()
    // The crashed host tells of no further turn end, but one it began still runs in this process.
    lastCompletedTurn = null
    await memoryRecord.after(BOT_ID, async () => undefined)
    turnContext = makeTurnContext()
    wireFeeds()
    expect(rig!.store.getRecord(SESSION)).toBeDefined()
    if (options?.legacyNoKeys) {
      await rig!.store.updateRecord(SESSION, { kind: 'context-compacted' })
    }
  }

  /** The message whose agent start Orca dies in: its process is recorded, its answer is not. */
  const sendIntoCrash = async (): Promise<void> => {
    const body = textMsg('Into the crash')
    const env = rig!.envelope(
      { body: agentSessionMessagePayload(body) },
      'agentSession.send',
      hostTestOperationId()
    )
    const lease = () => rig!.store.getRecord(SESSION)!.lease
    const expectedRuntimeFence = lease().runtimeFence
    void rig!.host
      .send(QUEUED_RIG_CALLER, { envelope: { ...env, expectedRuntimeFence }, body, userSend: true })
      .catch(() => {})
    await eventually(() => expect(lease().ownerProcess).not.toBeNull())
  }

  /** The message the crash held up goes to the agent once Orca is back. */
  const completeAfterCrash = async (): Promise<void> => {
    const last = () => rig!.dispatch.mock.calls.at(-1)![0]
    await eventually(() => expect(sentText(last().body)).toContain('Into the crash'))
    await completeTurn(last().clientMessageId)
  }

  return {
    homeDir,
    sendIntoCrash,
    completeAfterCrash,
    bot: () => botState,
    planOrigins,
    launchUpdateOrigins,
    sendAndComplete,
    deliverAndComplete,
    idleEvict,
    restartOrca,
    writeSoul: (text: string) => writeFile(join(homeDir, 'SOUL.md'), text),
    writeMemory: async (text: string) => {
      await memoryIdle()
      await writeFile(join(homeDir, 'MEMORY.md'), text)
    },
    settleTurnEnd: async (expectedCount: number) => {
      await eventually(() => expect(endedTurns.size).toBeGreaterThanOrEqual(expectedCount))
      await memoryRecord.after(BOT_ID, async () => undefined)
    },
    emitCompaction: async (helperId?: string) => {
      rig!.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `compact-${++turnSeq}` },
        claudeCompactionRow({
          type: 'system',
          subtype: 'compact_boundary',
          compact_metadata: { pre_tokens: 180_000, post_tokens: 40_000 }
        }),
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE, lifecycle: true, agentId: helperId }
      )
      rig!.providerEvents().publish()
      await rig!.host.flushStreamedEvents(SESSION)
      if (!helperId) {
        await eventually(() =>
          expect(rig!.store.getRecord(SESSION)?.botContextKeys).toBeUndefined()
        )
      }
    }
  }
}

const REWIND: AgentSessionRewindRecord = {
  operationId: 'rewind-1',
  callerKey: 'caller',
  itemId: 'item-1',
  expectedEpoch: 'epoch-1',
  phase: 'completed'
}
const recordRewind = async (rewind: AgentSessionRewindRecord) => {
  const { store } = rig!
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  await store.updateRecord(SESSION, { kind: 'rewind', fence, rewind })
  return fence
}
/** The last step of a rewind whose agent already went back, without a relaunch. */
const rewindInPlace = async () => {
  const succeeded = { ...REWIND, phase: 'provider-succeeded' as const }
  const fence = await recordRewind(succeeded)
  const { journal } = rig!.host.collaboratorsForTests().sessions.get(SESSION)!
  const receipt = rig!.store.conversationReceipts.rewind(SESSION, fence, succeeded)
  await journal.completeRewind(succeeded, fence, null, receipt)
}

const textMsg = (
  text: string,
  extra: Partial<AgentJournalMessageItem> = {}
): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }],
  ...extra
})

// Provider dispatch can complete before the host persists its context receipt.
function waitForContextReceipt() {
  return eventually(() =>
    expect(rig!.store.getRecord(SESSION)?.botContextKeys).toMatchObject({
      soul: expect.any(String),
      memory: expect.any(String),
      recentChats: expect.any(String)
    })
  )
}

it('keeps the digest across idle eviction, refreshes just the digest on restart and all files after compaction', async () => {
  const chat = await setupWiredBotChat()

  // Turn 1 (fresh start): launch preamble carried SOUL.md and MEMORY.md; turn carries digest once.
  const first = await chat.sendAndComplete(textMsg('Check the build'))
  expect(first).not.toContain('Your SOUL.md was updated')
  expect(first).toContain(RECENT_DIGEST.text)
  await waitForContextReceipt()

  // Resume after idle eviction with unchanged files: sends nothing extra.
  await chat.idleEvict()
  const afterIdle = await chat.sendAndComplete(textMsg('Any blockers?'))
  expect(afterIdle).toBe('Any blockers?')

  // Edit SOUL.md while stopped: sends updated SOUL.md once, then nothing on the next turn.
  await chat.idleEvict()
  await chat.writeSoul(SOUL_V2)
  const afterEdit = await chat.sendAndComplete(textMsg('Ship it'))
  expect(afterEdit).toContain('Your SOUL.md was updated')
  expect(afterEdit).toContain(SOUL_V2.trim())
  expect(afterEdit).not.toContain(RECENT_DIGEST.text)
  expect(await chat.sendAndComplete(textMsg('Next question'))).toBe('Next question')

  // Compaction through the real event sink clears memory + persisted keys -> next turn re-sends.
  await chat.emitCompaction()
  const afterCompact = await chat.sendAndComplete(textMsg('Post-compaction check'))
  expect(afterCompact).toContain('Your SOUL.md was updated')
  expect(afterCompact).toContain(SOUL_V2.trim())
  expect(afterCompact).toContain(MEMORY_V1.trim())
  expect(afterCompact).toContain(RECENT_DIGEST.text)
  expect(await chat.sendAndComplete(textMsg('Steady state'))).toBe('Steady state')

  await chat.restartOrca()
  const resumed = await chat.sendAndComplete(textMsg('After restart'))
  expect(resumed).toContain(RECENT_DIGEST.text)
  expect(resumed).not.toContain('Your SOUL.md was updated')
  expect(resumed).not.toContain(MEMORY_V1.trim())
  expect(await chat.sendAndComplete(textMsg('Again'))).toBe('Again')
})

it('restores only the retained prompt file a failed command changed and reverted', async () => {
  const chat = await setupWiredBotChat({ retainedPrompt: 'launched' })
  await chat.sendAndComplete(textMsg('Start'))
  await chat.settleTurnEnd(1)
  await waitForContextReceipt()
  await chat.emitCompaction()
  const unchanged = await chat.sendAndComplete(textMsg('Preview a different soul'), {
    duringTurn: async (id) => {
      await chat.writeSoul(SOUL_V2)
      const path = `../${HOME_ID}/SOUL.md`
      const command = `cp draft ${path}; cat ${path}; cp original ${path}; exit 1`
      rig!.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: id },
        claudeToolBody({
          tool: { id, name: 'Bash', input: { command } },
          result: { toolUseId: id, output: SOUL_V2, failed: true }
        }),
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await chat.writeSoul(SOUL_V1)
    }
  })
  expect(unchanged).not.toContain(SOUL_V1.trim())
  expect(unchanged).not.toContain(MEMORY_V1.trim())
  await chat.settleTurnEnd(2)
  await waitForContextReceipt()
  await chat.emitCompaction()
  const restored = await chat.sendAndComplete(textMsg('Continue'))
  expect(restored).toContain(SOUL_V1.trim())
  expect(restored).not.toContain(MEMORY_V1.trim())
})

// Wrongly counted as held, the bot goes on with outdated memory and nothing tells it.
it('after an Orca restart, tells a compacted chat only what changed since the prompt it gets back', async () => {
  const chat = await setupWiredBotChat({ retainedPrompt: 'launched' })
  const first = '- 2026-11-02 Maya signs off releases'
  const second = '- 2026-11-03 the staging port is 4100'
  const next = async () => {
    await waitForContextReceipt()
    await chat.emitCompaction()
    return chat.sendAndComplete(textMsg('After compaction'))
  }
  await chat.writeMemory(`${MEMORY_HEAD}${MEMORY_LONG}`)
  await chat.sendAndComplete(textMsg('Start'))

  await chat.restartOrca()
  await chat.sendAndComplete(textMsg('After restart'))
  const unchanged = await next()
  expect(unchanged).toContain('Use the MEMORY.md in the system prompt')
  expect(unchanged).not.toContain(MEMORY_V1.trim())

  await chat.writeMemory(`${MEMORY_HEAD}${first}\n${MEMORY_LONG}`)
  const changed = await next()
  expect(changed).toContain(`Added: ${first}`)
  expect(changed).not.toContain(MEMORY_V1.trim())

  await waitForContextReceipt()
  await chat.idleEvict()
  await chat.writeMemory(`${MEMORY_HEAD}${second}\n${first}\n${MEMORY_LONG}`)
  await chat.sendAndComplete(textMsg('Relaunched'))
  expect(await next()).toContain('Use the MEMORY.md in the system prompt')
})

// The chat still holds its old prompt plus the update, and would be told to go by that prompt alone.
it('keeps a fact a resumed chat was told when only its helper is compacted', async () => {
  const chat = await setupWiredBotChat({ retainedPrompt: 'launched' })
  await chat.writeMemory(`${MEMORY_HEAD}${MEMORY_LONG}`)
  await chat.sendAndComplete(textMsg('Start'))
  const fact = '- 2026-11-02 Maya signs off releases'
  await chat.writeMemory(`${MEMORY_HEAD}${fact}\n${MEMORY_LONG}`)
  expect(await chat.sendAndComplete(textMsg('Told'))).toContain(fact)

  await chat.restartOrca()
  await chat.sendAndComplete(textMsg('After restart'))
  await waitForContextReceipt()
  await chat.emitCompaction('helper-1')
  expect(await chat.sendAndComplete(textMsg('Helper compacted'))).toBe('Helper compacted')

  await waitForContextReceipt()
  await chat.emitCompaction()
  expect(await chat.sendAndComplete(textMsg('Chat compacted'))).toContain(
    'Use the MEMORY.md in the system prompt'
  )
})

// Taken for a rewind, every compaction from then on would put another MEMORY.md into the chat.
it.each(['an update of Orca', 'a change of its rules in a running chat'] as const)(
  'after %s, a compacted chat still gets only what changed',
  async (happened) => {
    const chat = await setupWiredBotChat({ retainedPrompt: 'launched' })
    await chat.sendAndComplete(textMsg('Start'))
    if (happened === 'an update of Orca') {
      await chat.restartOrca()
    }
    chat.bot().choices = { ...BOT_WORK_CHOICE_DEFAULTS, codeWork: 'self' }
    await chat.sendAndComplete(textMsg('New rules'))
    for (const round of ['First', 'Second']) {
      await waitForContextReceipt()
      await chat.emitCompaction()
      expect(await chat.sendAndComplete(textMsg(round))).not.toContain(MEMORY_V1.trim())
    }
  }
)

it.each(['at once', 'after a compaction', 'after a compaction and a turn that broke off'] as const)(
  'gives a chat rewound in place its whole files: %s',
  async (when) => {
    const chat = await setupWiredBotChat({ retainedPrompt: 'launched' })
    await chat.sendAndComplete(textMsg('Start'))
    chat.bot().choices = { ...BOT_WORK_CHOICE_DEFAULTS, codeWork: 'self' }
    await chat.sendAndComplete(textMsg('New rules'))
    await waitForContextReceipt()
    if (when !== 'at once') {
      await chat.emitCompaction()
    }
    if (when === 'after a compaction and a turn that broke off') {
      rig!.dispatch.mockResolvedValueOnce({
        state: 'rejected',
        ...agentSessionFailureWords(agentSessionFailureFact('attachmentInvalid'), {
          surface: 'rejection'
        })
      })
      await chat.sendAndComplete(textMsg('Broken off'), { refused: true })
    }
    await rewindInPlace()
    const next = await chat.sendAndComplete(textMsg('Rewound'))
    expect(next).toContain(MEMORY_V1.trim())
    expect(next).toContain(SOUL_V1.trim())
  }
)

// A list of changes doesn't say which section, so the bot would deploy to the port of the other one.
it.each(['live', 'restarted'] as const)(
  'gives a compacted %s chat its whole memory when a section of it changed',
  async (which) => {
    const [first, second] = ['- the port is 4100', '- the port is 4200']
    const memory = (production: string, staging: string) =>
      `${MEMORY_LONG}\n## Production\n${production}\n\n## Staging\n${staging}\n`
    const chat = await setupWiredBotChat({
      retainedPrompt: 'launched',
      memory: memory(first, second)
    })
    await chat.sendAndComplete(textMsg('Start'))
    if (which === 'restarted') {
      await chat.restartOrca()
      await chat.sendAndComplete(textMsg('After restart'))
    }
    await waitForContextReceipt()
    const swapped = memory(second, first)
    await chat.writeMemory(swapped)
    await chat.emitCompaction()
    expect(await chat.sendAndComplete(textMsg('After compaction'))).toContain(swapped.trim())

    await waitForContextReceipt()
    const added = memory(first, `${second}\n- the port is 4300`)
    await chat.writeMemory(added)
    await chat.emitCompaction()
    expect(await chat.sendAndComplete(textMsg('After the next'))).toContain(added.trim())
  }
)

// Nothing proves which files an agent that ran on was started with, whatever the record says.
it.each(['crash', 'clear', 'switch', 'rewind', 'older Orca'] as const)(
  'gives an agent that ran on past an Orca restart its whole files after a compaction: %s',
  async (happened) => {
    const agent: { retainedPrompt: 'launched' | 'kept' } = { retainedPrompt: 'launched' }
    let answering = true
    const chat = await setupWiredBotChat(Object.assign(agent, { answers: () => answering }))
    await chat.sendAndComplete(textMsg('Start'))
    await waitForContextReceipt()
    await chat.idleEvict()
    const { store } = rig!
    const { lease } = store.getRecord(SESSION)!
    if (happened === 'clear') {
      const operation = { callerKey: 'caller', operationId: 'clear-1' }
      const done = { command: 'clear', phase: 'committed', state: 'completed' } as const
      await store.commitOperationReceipt(
        store.conversationReceipts.clear(
          () => ({
            sessionId: SESSION,
            fence: lease.runtimeFence,
            command: { ...done, ...operation },
            now: HOST_TEST_NOW
          }),
          operation
        )
      )
    } else if (happened === 'switch') {
      for (const provider of ['codex', 'claude'] as const) {
        const { accountHome } = store.getRecord(SESSION)!
        await store.updateRecord(SESSION, {
          kind: 'commit-provider-switch',
          commit: { provider, accountHome, now: HOST_TEST_NOW }
        })
      }
    } else if (happened === 'rewind') {
      await recordRewind(REWIND)
    }
    await chat.writeMemory('- 2026-11-02 canary runs on Fridays\n')
    if (happened === 'older Orca') {
      // It starts agents without recording their files.
      agent.retainedPrompt = 'kept'
      await chat.sendAndComplete(textMsg('Started by the older Orca'))
    } else {
      answering = false
      await chat.sendIntoCrash()
    }
    await chat.writeMemory(MEMORY_V1)
    agent.retainedPrompt = 'kept'
    answering = true
    await chat.restartOrca()
    await chat.sendAndComplete(textMsg('Reattached'))
    if (happened !== 'older Orca') {
      await chat.completeAfterCrash()
    }
    await waitForContextReceipt()
    await chat.emitCompaction()
    const next = await chat.sendAndComplete(textMsg('After compaction'))
    expect(next).toContain(MEMORY_V1.trim())
    expect(next).toContain(SOUL_V1.trim())
  }
)

// That program ran without Orca's prompt, so the chat no longer has the bot's files.
it('gives a chat its whole files again after a compaction another program ran', async () => {
  const chat = await setupWiredBotChat({ retainedPrompt: 'launched' })
  await chat.sendAndComplete(textMsg('Start'))
  await chat.restartOrca()
  await chat.sendAndComplete(textMsg('After restart'))
  const transcriptPath = join(chat.homeDir, 'transcript.jsonl')
  const rows = [
    ...claudeTurn('0', null, 0, 'First', 'First reply'),
    ...claudeTurn('1', 'd0', 10, 'Outside', 'Outside reply'),
    claudeRow('c1', null, 20, {
      logicalParentUuid: 'd1',
      type: 'system',
      subtype: 'compact_boundary',
      content: 'Compacted',
      compactMetadata: { trigger: 'auto', preTokens: 39_559 }
    }),
    ...claudeTurn('2', 'c1', 30, 'On', 'Yes')
  ]
  await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
  expect(
    await catchUpClaudeTranscript({
      sessionId: SESSION,
      providerSessionId: TEST_PROVIDER,
      leafUuid: 'a0',
      claudeConfigDir: chat.homeDir,
      transcriptPath,
      skipEmptyCommit: true,
      sink: rig!.providerEvents()
    })
  ).toBe(true)
  await eventually(() => expect(rig!.store.getRecord(SESSION)?.botContextKeys).toBeUndefined())
  const next = await chat.sendAndComplete(textMsg('After the import'))
  expect(next).toContain(MEMORY_V1.trim())
  expect(next).toContain(SOUL_V1.trim())
})

it('does not let an in-flight turn taken receipt overwrite a compaction clear', async () => {
  const chat = await setupWiredBotChat()
  await chat.sendAndComplete(textMsg('Initial'))
  await chat.writeSoul(SOUL_V2)
  chat.bot().name = 'Juno'

  // Hold dispatch open while a compaction commits in flight, then release dispatch so taken runs after compaction.
  const dispatchEntered = Promise.withResolvers<void>()
  const releaseDispatch = Promise.withResolvers<void>()
  rig!.dispatch.mockImplementationOnce(async () => {
    dispatchEntered.resolve()
    await releaseDispatch.promise
    return { state: 'admitted' as const }
  })
  const inFlight = chat.sendAndComplete(textMsg('Turn racing compaction'))
  await dispatchEntered.promise
  await chat.emitCompaction()
  releaseDispatch.resolve()
  await inFlight

  // Pre-compaction keys from the racing turn must not be written back.
  expect(rig!.store.getRecord(SESSION)?.botContextKeys).toBeUndefined()
  const next = await chat.sendAndComplete(textMsg('After racing compaction'))
  expect(next).toContain('Your name is Juno.')
  expect(next).toContain(SOUL_V2.trim())
  expect(next).toContain(MEMORY_V1.trim())
})

it('does not let a delayed turn end overwrite a newer SOUL.md key after compaction', async () => {
  const SOUL_V3 = '# Pip\n\nInclude latency metrics in every status.\n'
  const turn2ReadEntered = Promise.withResolvers<void>()
  const releaseTurn2Read = Promise.withResolvers<void>()
  const chat = await setupWiredBotChat({
    turnEndWaitMs: 10,
    beforeTurnEndRead: async (turnId) => {
      if (turnId === 'turn-2') {
        turn2ReadEntered.resolve()
        await releaseTurn2Read.promise
      }
    }
  })

  await chat.sendAndComplete(textMsg('Warm up'))
  await chat.settleTurnEnd(1)

  // Turn 2 writes SOUL_V2, then its turnEnded pauses before reading journal rows.
  await chat.sendAndComplete(textMsg('Write soul v2'), {
    duringTurn: async (turnId) => {
      await chat.writeSoul(SOUL_V2)
      rig!.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-soul` },
        {
          kind: 'tool-call',
          name: 'Write',
          state: 'completed',
          input: { file_path: join(chat.homeDir, 'SOUL.md'), content: SOUL_V2 }
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
  })
  await turn2ReadEntered.promise

  // Compaction clears keys; external edit writes SOUL_V3; Turn 3 delivers SOUL_V3 and persists its key.
  await chat.emitCompaction()
  await chat.writeSoul(SOUL_V3)
  const turn3 = await chat.sendAndComplete(textMsg('Post-compaction turn'))
  expect(turn3).toContain(SOUL_V3.trim())
  await waitForContextReceipt()
  const postCompactionSoulKey = rig!.store.getRecord(SESSION)?.botContextKeys?.soul
  expect(postCompactionSoulKey).toBeDefined()

  // Release delayed Turn 2: it must not overwrite Turn 3's newer SOUL_V3 key with stale SOUL_V2.
  releaseTurn2Read.resolve()
  await chat.settleTurnEnd(3)
  expect(rig!.store.getRecord(SESSION)?.botContextKeys?.soul).toBe(postCompactionSoulKey)

  // Returning disk to SOUL_V2 before restart must still deliver SOUL_V2 (agent currently holds SOUL_V3).
  await chat.writeSoul(SOUL_V2)
  await chat.restartOrca()
  const afterRestart = await chat.sendAndComplete(textMsg('After restart'))
  expect(afterRestart).toContain('Your SOUL.md was updated')
  expect(afterRestart).toContain(SOUL_V2.trim())
})

it('persists only the SOUL.md content the turn wrote so a concurrent external edit still arrives after restart', async () => {
  const SOUL_EXTERNAL = '# Pip\n\nAlways link the incident channel.\n'
  const chat = await setupWiredBotChat()
  await chat.sendAndComplete(textMsg('Warm up'))
  await chat.settleTurnEnd(1)

  // Agent writes SOUL_V2, then an external editor overwrites disk with SOUL_EXTERNAL before turn end.
  await chat.sendAndComplete(textMsg('Update soul'), {
    duringTurn: async (turnId) => {
      await chat.writeSoul(SOUL_V2)
      rig!.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-soul` },
        {
          kind: 'tool-call',
          name: 'Write',
          state: 'completed',
          input: { file_path: join(chat.homeDir, 'SOUL.md'), content: SOUL_V2 }
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await chat.writeSoul(SOUL_EXTERNAL)
    }
  })
  await chat.settleTurnEnd(2)

  // Restart must deliver SOUL_EXTERNAL instead of treating the end-of-turn disk read as the agent's own write.
  await chat.restartOrca()
  const resumed = await chat.sendAndComplete(textMsg('After restart'))
  expect(resumed).toContain('Your SOUL.md was updated')
  expect(resumed).toContain(SOUL_EXTERNAL.trim())
})
