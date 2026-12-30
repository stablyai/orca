// End-to-end bot turn context persistence across idle eviction, compaction, Orca restart, and firstRun.
import {
  BOT_WORK_CHOICE_DEFAULTS,
  type BotWorkChoices
} from '#shared/bots/settings/bot-work-choices'
import { mkdirSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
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
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { keptRunningProviderRelayPid } from '../../provider-relay/provider-relay-launch-inventory'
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
const CANARY = '- 2026-11-01 canary runs on Tuesdays'
const MEMORY_REST = '- 2026-10-02 the team meets at ten\n- 2026-10-01 docs live in the wiki\n'
const MEMORY_V1 = `${CANARY}\n${MEMORY_REST}`
const RECENT_DIGEST = {
  text: '[Orca: your other chats active in the last 48 h]\nchat-tango  "Release check"',
  key: 'digest-v1'
}

let rig: QueuedMessageTestRig | undefined

vi.mock(import('../../provider-relay/provider-relay-launch-inventory'), async (original) => ({
  ...(await original()),
  keptRunningProviderRelayPid: vi.fn(() => null)
}))

afterEach(async () => {
  vi.mocked(keptRunningProviderRelayPid).mockReturnValue(null)
  await rig?.dispose()
  rig = undefined
})

const sentText = (message: AgentJournalMessageItem): string =>
  message.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')

/** Wire real botSessionInstructions + createBotTurnContext + StructuredAgentSessionHost together. */
async function setupWiredBotChat(options?: {
  soul?: string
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
  let turnEnds = 0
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
    compacted: (...args: Parameters<NonNullable<typeof turnContext.compacted>>) =>
      turnContext.compacted?.(...args),
    providerDisconnected: (id: string) => turnContext.providerDisconnected?.(id),
    unrun: (id: string, messageId: string) => turnContext.unrun?.(id, messageId),
    compactionGeneration: (id: string) => turnContext.compactionGeneration?.(id) ?? 0,
    handedOver: (id: string, msg: AgentJournalMessageItem) => turnContext.handedOver?.(id, msg),
    turnRunning: (id: string) => turnContext.turnRunning?.(id),
    turnEnded: (...args: Parameters<NonNullable<typeof turnContext.turnEnded>>) => {
      turnEnds += 1
      const [sessionId, turnId, readItems, ...rest] = args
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
      writeFileSync(join(homeDir, 'MEMORY.md'), MEMORY_V1)
    },
    hostDeps: {
      turnContext: wiredTurnContext
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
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
    await rig!.settleAccepted(sendId, turnId)
    rig!
      .providerEvents()
      .appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-open` },
        { kind: 'turn', turnId, state: 'running', userItemId: `orca:${sendId}` },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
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
  }

  const sendAndComplete = async (
    body: AgentJournalMessageItem,
    {
      internal = false,
      duringTurn
    }: { internal?: boolean; duringTurn?: (turnId: string) => Promise<void> } = {}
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
    await completeTurn(sendId, duringTurn)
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
    now += 31 * 60_000
    await rig!.host.collaboratorsForTests().lifetime.idleSweep.tick()
    await eventually(() =>
      expect(rig!.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBeUndefined()
    )
  }

  const restartOrca = async () => {
    await rig!.crashRestartHostFromDisk()
    turnContext = makeTurnContext()
    wireFeeds()
    expect(rig!.store.getRecord(SESSION)).toBeDefined()
    if (options?.legacyNoKeys) {
      await rig!.store.updateRecord(SESSION, { kind: 'context-compacted' })
    }
  }

  return {
    homeDir,
    bot: () => botState,
    planOrigins,
    launchUpdateOrigins,
    sendAndComplete,
    deliverAndComplete,
    idleEvict,
    restartOrca,
    writeSoul: (text: string) => writeFile(join(homeDir, 'SOUL.md'), text),
    writeMemory: (text: string) => writeFile(join(homeDir, 'MEMORY.md'), text),
    forget: (fact: string) => memoryRecord.forget(BOT_ID, homeDir, fact, { kind: 'owner' }),
    settleTurnEnd: async (expectedCount: number) => {
      await eventually(() => expect(turnEnds).toBeGreaterThanOrEqual(expectedCount))
      await memoryRecord.after(BOT_ID, async () => undefined)
    },
    emitCompaction: async () => {
      rig!.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `compact-${++turnSeq}` },
        claudeCompactionRow({
          type: 'system',
          subtype: 'compact_boundary',
          compact_metadata: { pre_tokens: 180_000, post_tokens: 40_000 }
        }),
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE, lifecycle: true }
      )
      rig!.providerEvents().publish()
      await rig!.host.flushStreamedEvents(SESSION)
    }
  }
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

it('keeps the digest across idle eviction and refreshes just the digest on restart and compaction', async () => {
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

  // Compaction clears the persisted keys, but brings back the start text, which holds both files.
  await chat.emitCompaction()
  await eventually(() => expect(rig!.store.getRecord(SESSION)?.botContextKeys).toBeUndefined())
  const afterCompact = await chat.sendAndComplete(textMsg('Post-compaction check'))
  expect(afterCompact).not.toContain('Your SOUL.md was updated')
  expect(afterCompact).not.toContain('Your MEMORY.md changed')
  expect(afterCompact).toContain(RECENT_DIGEST.text)
  await waitForContextReceipt()
  expect(await chat.sendAndComplete(textMsg('Steady state'))).toBe('Steady state')

  await chat.restartOrca()
  const resumed = await chat.sendAndComplete(textMsg('After restart'))
  expect(resumed).toContain(RECENT_DIGEST.text)
  expect(resumed).not.toContain('Your SOUL.md was updated')
  expect(resumed).not.toContain('Your MEMORY.md changed')
  expect(await chat.sendAndComplete(textMsg('Again'))).toBe('Again')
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
  await eventually(() => expect(rig!.store.getRecord(SESSION)?.botContextKeys).toBeUndefined())
  releaseDispatch.resolve()
  await inFlight

  // Pre-compaction keys from the racing turn must not be written back.
  expect(rig!.store.getRecord(SESSION)?.botContextKeys).toBeUndefined()
  const next = await chat.sendAndComplete(textMsg('After racing compaction'))
  expect(next).toContain('Your name is Juno.')
  expect(next).toContain(SOUL_V2.trim())
  expect(next).toContain('Your MEMORY.md changed')
})

// The start text a compaction brings back is older than the chat: without these lines the bot
// follows facts that were changed or removed since.
it('tells a compacted chat what changed since its start text, and since it was last told', async () => {
  const chat = await setupWiredBotChat()
  const second = '- 2026-11-02 Maya signs off releases'
  const third = '- 2026-11-03 the staging port is 4100'
  await chat.sendAndComplete(textMsg('Hello'))

  await chat.writeMemory(`${second}\n${MEMORY_V1}`)
  await chat.forget(CANARY)
  expect(await chat.sendAndComplete(textMsg('Told once'))).toContain(second)
  await chat.emitCompaction()
  const again = await chat.sendAndComplete(textMsg('After compaction'))
  expect(again).toContain(`Added:\n<<<\n${second}\n>>>`)
  expect(again).toContain(`Removed:\n<<<\n${CANARY}\n>>>`)
  expect(await chat.sendAndComplete(textMsg('Steady'))).toBe('Steady')

  // The relaunched start text already has the third fact, but the summary was made without it.
  await chat.emitCompaction()
  await chat.idleEvict()
  await chat.writeMemory(`${third}\n${second}\n${MEMORY_REST}`)
  const relaunched = await chat.sendAndComplete(textMsg('After relaunch'))
  expect(relaunched).toContain(third)
  expect(relaunched).toContain(`Removed:\n<<<\n${CANARY}\n>>>`)
  expect(relaunched).not.toContain('Its current text follows')
})

it('tells a compacted chat that a fact it wrote during that turn is gone', async () => {
  const chat = await setupWiredBotChat()
  const own = '- 2026-11-05 the bot wrote this itself'
  await chat.sendAndComplete(textMsg('Hello'))
  await chat.sendAndComplete(textMsg('Note it down'), {
    duringTurn: async () => {
      await chat.writeMemory(`${own}\n${MEMORY_V1}`)
      await chat.emitCompaction()
    }
  })
  await chat.settleTurnEnd(2)
  await chat.forget(own)
  expect(await chat.sendAndComplete(textMsg('After forgetting'))).toContain(`Removed:\n<<<\n${own}`)
})

it('sends the memory whole after a compaction by an agent kept from before the launch', async () => {
  const chat = await setupWiredBotChat()
  await chat.sendAndComplete(textMsg('Hello'))
  await chat.forget(CANARY)
  await chat.sendAndComplete(textMsg('Told once'))
  // Its start text still has the canary line, which this launch's files don't.
  vi.mocked(keptRunningProviderRelayPid).mockReturnValue(4711)
  await chat.restartOrca()
  await chat.sendAndComplete(textMsg('After restart'))
  await chat.emitCompaction()
  expect(await chat.sendAndComplete(textMsg('After compaction'))).toContain(MEMORY_REST.trim())
})

it('sends the memory whole when a compaction overtook a change the chat was being told', async () => {
  const chat = await setupWiredBotChat()
  await chat.sendAndComplete(textMsg('Hello'))
  await chat.forget(CANARY)
  const send = rig!.dispatch.getMockImplementation()!
  rig!.dispatch.mockImplementationOnce(async (input) => {
    await chat.emitCompaction()
    return send(input)
  })
  const overtaken = await chat.sendAndComplete(textMsg('Told while compacting'))
  expect(overtaken).toContain(`Removed:\n<<<\n${CANARY}\n>>>`)
  await chat.writeMemory(MEMORY_V1)
  expect(await chat.sendAndComplete(textMsg('Set back'))).toContain(CANARY)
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
  await eventually(() => expect(rig!.store.getRecord(SESSION)?.botContextKeys).toBeUndefined())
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
