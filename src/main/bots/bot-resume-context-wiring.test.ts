// End-to-end bot turn context persistence across idle eviction, compaction, Orca restart, and firstRun.
import { mkdirSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionMessagePayload } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../antigravity/antigravity-acp-launch-spec'
import { structuredAgentsDeclaringNothing } from '../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { botResumeEvents } from './bot-resume-events.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import { subscribeTurnContextFeeds } from '../runtime/agent-session/installation/structured-agent-session-turn-context-feeds'
import { BOT_CREATED_KICKOFF } from '../../shared/bot-created-kickoff'
import { starterSoul } from '../../shared/bot-soul'
import { deliver, type BotChatSender } from './bot-chat-delivery'
import { botFirstRun } from './bot-first-run'
import { localBotHomeFilesystem } from './bot-home'
import { createBotMemoryRecord } from './bot-memory-record'
import { BOT_APPEND_FIRST_RUN_RULES, BOT_FIRST_RUN_RULES } from './bot-preamble'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'
import type { BotTurnLists } from './bot-turn-lists'

const HOME_ID = 'pip-home'
const BOT_ID = 'bot-pip'
const SOUL_V1 = '# Pip\n\nKeep status updates to three lines.\n'
const SOUL_V2 = '# Pip\n\nInclude the deploy SHA in every update.\n'
const MEMORY_V1 = '- 2026-11-01 canary runs on Tuesdays\n'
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
  antigravity?: boolean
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
    agent: 'claude' | 'antigravity'
    folderWorkspaceId: string
    chatSessionId: string
    firstRun?: true
  } = {
    id: BOT_ID,
    name: 'Pip',
    agent: options?.antigravity ? 'antigravity' : 'claude',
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
      undefined,
      options?.turnEndWaitMs
    )
  }
  let turnContext = makeTurnContext()
  let homeDir = ''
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
            provider: botState.agent,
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
    attach: options?.antigravity
      ? {
          provider: 'antigravity',
          agent: 'antigravity',
          providerHandle: undefined,
          accountHome: { variable: 'GEMINI_HOME', path: '/private-fixture/antigravity' }
        }
      : { providerHandle: undefined },
    beforeAttach: (_host, root) => {
      homeDir = join(root, 'pip-home')
      mkdirSync(homeDir, { recursive: true })
      writeFileSync(join(homeDir, 'SOUL.md'), soul)
      writeFileSync(join(homeDir, 'MEMORY.md'), MEMORY_V1)
    },
    hostDeps: {
      ...(options?.antigravity && {
        agents: structuredAgentsDeclaringNothing([
          acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC)
        ])
      }),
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

  const { completeTurn, emitCompaction } = botResumeEvents(rig, botState.agent)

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
    const record = rig!.store.getRecord(SESSION)
    expect(record).toBeDefined()
    if (options?.legacyNoKeys) {
      await rig!.store.updateRecord(SESSION, { kind: 'clear-bot-context-keys' })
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
    settleTurnEnd: async (expectedCount: number) => {
      await eventually(() => expect(turnEnds).toBeGreaterThanOrEqual(expectedCount))
      await memoryRecord.after(BOT_ID, async () => undefined)
    },
    emitCompaction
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
  await eventually(() => expect(rig!.store.getRecord(SESSION)?.botContextKeys).toBeUndefined())
  const afterCompact = await chat.sendAndComplete(textMsg('Post-compaction check'))
  expect(afterCompact).toContain('Your SOUL.md was updated')
  expect(afterCompact).toContain(SOUL_V2.trim())
  expect(afterCompact).toContain('Your MEMORY.md changed')
  expect(afterCompact).toContain(RECENT_DIGEST.text)
  expect(await chat.sendAndComplete(textMsg('Steady state'))).toBe('Steady state')

  await chat.restartOrca()
  const resumed = await chat.sendAndComplete(textMsg('After restart'))
  expect(resumed).toContain(RECENT_DIGEST.text)
  expect(resumed).not.toContain('Your SOUL.md was updated')
  expect(resumed).not.toContain('Your MEMORY.md changed')
  expect(await chat.sendAndComplete(textMsg('Again'))).toBe('Again')
})

it('keeps only Antigravity launch memory through compaction and a cold resume', async () => {
  const chat = await setupWiredBotChat({ antigravity: true })
  await chat.sendAndComplete(textMsg('Start'))
  await waitForContextReceipt()
  const memory = rig!.store.getRecord(SESSION)!.botContextKeys!.memory
  await chat.emitCompaction()
  const next = await chat.sendAndComplete(textMsg('Continue'))
  expect(next).not.toContain('Your MEMORY.md changed')
  expect(next).not.toContain(MEMORY_V1.trim())
  expect(next).toContain(SOUL_V1.trim())
  expect(next).toContain(RECENT_DIGEST.text)

  await chat.writeMemory(`${MEMORY_V1}- 2026-11-05 deploy at noon\n`)
  expect(await chat.sendAndComplete(textMsg('Read edits'))).toContain('deploy at noon')
  await chat.emitCompaction()
  await eventually(() => expect(rig!.store.getRecord(SESSION)?.botContextKeys).toEqual({ memory }))
  await chat.restartOrca()
  const resumed = await chat.sendAndComplete(textMsg('Resume'))
  expect(resumed).toContain('deploy at noon')
  expect(resumed).toContain(SOUL_V1.trim())
  await chat.emitCompaction()
  expect(await chat.sendAndComplete(textMsg('Unknown prompt'))).toContain(MEMORY_V1.trim())
})

it('treats legacy sessions saved without botContextKeys as unknown and sends once without crashing', async () => {
  const chat = await setupWiredBotChat({ legacyNoKeys: true })
  await chat.sendAndComplete(textMsg('Initial turn'))
  await waitForContextReceipt()
  await chat.restartOrca()

  const resumed = await chat.sendAndComplete(textMsg('Legacy resume'))
  expect(resumed).toContain('Your SOUL.md was updated')
  expect(resumed).toContain(SOUL_V1.trim())
  expect(await chat.sendAndComplete(textMsg('Following turn'))).toBe('Following turn')
})

it('delivers first-run rules via launchUpdate for kickoff, takeover, card-answer, and attachments while skipping mail, automation, and connector turns', async () => {
  const chat = await setupWiredBotChat({ soul: SOUL_V1, firstRun: true })

  // Real deliver(..., 'bot-created') omits personsMessage and routes through launchUpdate.
  const kickoff = await chat.deliverAndComplete(BOT_CREATED_KICKOFF, 'bot-created')
  expect(chat.launchUpdateOrigins).toEqual(['bot-created'])
  expect(chat.planOrigins).toEqual([])
  expect(kickoff).toContain('## First run')
  expect(kickoff.startsWith(BOT_APPEND_FIRST_RUN_RULES)).toBe(true)
  expect(kickoff).not.toContain(BOT_FIRST_RUN_RULES)
  expect(chat.bot().firstRun).toBe(true)

  // Worker mail through launchUpdate does not prepend first-run notice, and clears firstRun.
  const mail = await chat.sendAndComplete(
    textMsg('Worker completed check', {
      from: { kind: 'agent', senders: [], orchestration: null }
    }),
    { internal: true }
  )
  expect(mail).not.toContain('## First run')
  await eventually(() => expect(chat.bot().firstRun).toBeUndefined())

  // Workspace takeover first turn routes through launchUpdate and carries first-run rules.
  await rig!.dispose()
  rig = undefined
  const takeover = await setupWiredBotChat({ soul: starterSoul('Pip'), firstRun: true })
  const tookOverTurn = await takeover.deliverAndComplete('Orca handed you workspace ws-alpha.', {
    kind: 'took-over',
    tookOver: { workspace: 'ws-alpha', goal: 'Check CI', home: true }
  })
  expect(takeover.launchUpdateOrigins).toEqual(['took-over'])
  expect(takeover.planOrigins).toEqual([])
  expect(tookOverTurn).toContain('## First run')
  expect(tookOverTurn).toContain(BOT_FIRST_RUN_RULES)
  await eventually(() => expect(takeover.bot().firstRun).toBeUndefined())

  // Immediate card-answer on an idle chat routes through launchUpdate and carries first-run rules.
  await rig!.dispose()
  rig = undefined
  const card = await setupWiredBotChat({ soul: SOUL_V1, firstRun: true })
  await card.deliverAndComplete(BOT_CREATED_KICKOFF, 'bot-created')
  const cardTurn = await card.deliverAndComplete(
    'Connected account sample@example.com.',
    'card-answer'
  )
  expect(card.launchUpdateOrigins).toEqual(['bot-created', 'card-answer'])
  expect(card.planOrigins).toEqual([])
  expect(cardTurn).toContain('## First run')
  expect(cardTurn).toContain(BOT_APPEND_FIRST_RUN_RULES)
  await eventually(() => expect(card.bot().firstRun).toBeUndefined())

  // Owner message with an image attachment routes through launchUpdate and carries first-run rules.
  await rig!.dispose()
  rig = undefined
  const attach = await setupWiredBotChat({ soul: SOUL_V1, firstRun: true })
  await attach.deliverAndComplete(BOT_CREATED_KICKOFF, 'bot-created')
  const attachTurn = await attach.sendAndComplete({
    kind: 'message',
    role: 'user',
    blocks: [
      { type: 'text', text: 'Please review this screenshot' },
      { type: 'image-ref', path: '/tmp/sample-screenshot.png' }
    ]
  })
  expect(attach.launchUpdateOrigins).toEqual(['bot-created', 'user'])
  expect(attach.planOrigins).toEqual([])
  expect(attachTurn).toContain('## First run')
  expect(attachTurn).toContain(BOT_APPEND_FIRST_RUN_RULES)
  await eventually(() => expect(attach.bot().firstRun).toBeUndefined())

  // Automation turn after kickoff does not prepend first-run rules and clears firstRun.
  await rig!.dispose()
  rig = undefined
  const automated = await setupWiredBotChat({ soul: SOUL_V1, firstRun: true })
  await automated.deliverAndComplete(BOT_CREATED_KICKOFF, 'bot-created')
  const autoTurn = await automated.sendAndComplete(
    textMsg('Run morning triage', {
      origin: 'automation-run',
      memorySource: 'automation:morning-triage'
    })
  )
  expect(autoTurn).not.toContain('## First run')
  await eventually(() => expect(automated.bot().firstRun).toBeUndefined())
  const laterOwner = await automated.sendAndComplete(textMsg('Status?'))
  expect(laterOwner).not.toContain('## First run')

  // Connector turn after kickoff does not prepend first-run rules.
  await rig!.dispose()
  rig = undefined
  const connector = await setupWiredBotChat({ soul: SOUL_V1, firstRun: true })
  await connector.deliverAndComplete(BOT_CREATED_KICKOFF, 'bot-created')
  const connectorTurn = await connector.sendAndComplete(
    textMsg('Check the build', { origin: 'connector', memorySource: 'Slack #ops' })
  )
  expect(connectorTurn).not.toContain('## First run')
  await eventually(() => expect(connector.bot().firstRun).toBeUndefined())
})

it('persists agent-authored SOUL.md and MEMORY.md edits so an external revert before restart still resends', async () => {
  let lists: BotTurnLists | null = { chats: RECENT_DIGEST }
  const chat = await setupWiredBotChat({ lists: async () => lists })
  await chat.sendAndComplete(textMsg('Warm up'))
  await waitForContextReceipt()
  await chat.settleTurnEnd(1)
  const beforeKeys = rig!.store.getRecord(SESSION)?.botContextKeys

  const memoryV2 = `${MEMORY_V1}- 2026-11-05 staging deploys run at noon\n`
  await chat.sendAndComplete(textMsg('Update your files'), {
    duringTurn: async (turnId) => {
      await chat.writeSoul(SOUL_V2)
      await chat.writeMemory(memoryV2)
      for (const [suffix, file, content] of [
        ['soul', 'SOUL.md', SOUL_V2],
        ['mem', 'MEMORY.md', memoryV2]
      ]) {
        rig!.providerEvents().appendItem(
          { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-${suffix}` },
          {
            kind: 'tool-call',
            name: 'Write',
            state: 'completed',
            input: { file_path: join(chat.homeDir, file), content }
          },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
      }
    }
  })
  await eventually(() => {
    const keys = rig!.store.getRecord(SESSION)?.botContextKeys
    expect(keys?.soul).toBeDefined()
    expect(keys?.soul).not.toBe(beforeKeys?.soul)
    expect(keys?.memory).toBeDefined()
    expect(keys?.memory).not.toBe(beforeKeys?.memory)
  })

  // Isolate file updates from the normal cold-start list refresh.
  lists = null
  // Unchanged self-edited files skip resend after restart.
  await chat.restartOrca()
  expect(await chat.sendAndComplete(textMsg('After restart unchanged'))).toBe(
    'After restart unchanged'
  )
  await chat.settleTurnEnd(3)

  // Externally revert both files to v1 while Orca is stopped/restarting: resume sees persisted v2 !== disk v1 and resends v1.
  await chat.writeSoul(SOUL_V1)
  await chat.writeMemory(MEMORY_V1)
  await chat.restartOrca()
  const afterRevert = await chat.sendAndComplete(textMsg('After external revert'))
  expect(afterRevert).toContain('Your SOUL.md was updated')
  expect(afterRevert).toContain(SOUL_V1.trim())
  expect(afterRevert).toContain('Your MEMORY.md changed')
  expect(afterRevert).toContain(MEMORY_V1.trim())
})

it('does not let an in-flight turn taken receipt overwrite a compaction clear', async () => {
  const chat = await setupWiredBotChat()
  await chat.sendAndComplete(textMsg('Initial'))
  await chat.writeSoul(SOUL_V2)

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
  expect(next).toContain('Your SOUL.md was updated')
  expect(next).toContain(SOUL_V2.trim())
  expect(next).toContain('Your MEMORY.md changed')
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

const EDITED_LISTS = { chats: { key: 'b', text: 'Echo' }, work: { key: '2', text: 'Stopped job' } }

async function startListChat(onStoppedRequest?: () => void) {
  const lists: BotTurnLists = { chats: RECENT_DIGEST, work: { key: '1', text: 'Build' } }
  const chat = await setupWiredBotChat({ lists: async () => lists, onStoppedRequest })
  await chat.sendAndComplete(textMsg('Start'))
  return { chat, lists }
}

function expectOnlyList(text: string, present: string, absent: string) {
  expect(text).toContain(present)
  expect(text).not.toContain(absent)
}

it('resends a possibly delivered list when its old value returns', async () => {
  const { chat, lists } = await startListChat()
  lists.chats = EDITED_LISTS.chats
  rig!.dispatch.mockRejectedValueOnce(new Error('lost acknowledgement'))
  expect(await chat.sendAndComplete(textMsg('Next'))).toContain('Echo')
  lists.chats = RECENT_DIGEST
  expectOnlyList(await chat.sendAndComplete(textMsg('Recover')), 'chat-tango', 'Build')
  expect(await chat.sendAndComplete(textMsg('Again'))).toBe('Again')
})

it('refreshes once after the current provider exits, ignoring late exit reports', async () => {
  const chat = await setupWiredBotChat()
  await chat.sendAndComplete(textMsg('Start'))
  const exit = {
    type: 'ended',
    sessionId: SESSION,
    fence: 1,
    acquisitionGeneration: 'generation-1',
    cause: 'unexpected-exit',
    reason: 'connection lost'
  } as const
  await rig!.host.handleAdapterEvent({ ...exit, acquisitionGeneration: 'older' })
  expect(await chat.sendAndComplete(textMsg('Still here'))).toBe('Still here')
  await rig!.host.handleAdapterEvent(exit)
  expect(await chat.sendAndComplete(textMsg('Recover'))).toContain('chat-tango')
  await rig!.host.handleAdapterEvent(exit)
  expect(await chat.sendAndComplete(textMsg('Again'))).toBe('Again')
})

async function admitListUpdate(update: BotTurnLists) {
  const settled = Promise.withResolvers<void>()
  const { chat, lists } = await startListChat(() => settled.resolve(unrun()))
  Object.assign(lists, update)
  const id = await rig!.workingSend()
  await eventually(async () => expect((await rig!.submission(id))?.handedOverAt).toBeDefined())
  const unrun = () =>
    rig!.host.settleLateDispatch({
      sessionId: SESSION,
      clientMessageId: id,
      state: 'rejected',
      unrun: true,
      ...agentSessionFailureWords(agentSessionFailureFact('cancelled'), { surface: 'rejection' })
    })
  return { chat, lists, id, unrun, settled: settled.promise }
}

it('retries an unrun clear after Stop and immediate workspace sleep', async () => {
  const { chat, settled } = await admitListUpdate({ work: null })
  expect((await rig!.stop()).ok).toBe(true)
  const sleep = await rig!.host.sleepWorkspace(folderWorkspaceKey(HOME_ID))
  expect(sleep.stoppedSessionIds).toContain(SESSION)
  await settled
  expectOnlyList(await chat.sendAndComplete(textMsg('Next')), 'no live work', 'chat-tango')
  expect(await chat.sendAndComplete(textMsg('Again'))).toBe('Again')
})

it('retries only the unrun chat when newer work overlaps Stop', async () => {
  const { chat, lists, id, settled, unrun } = await admitListUpdate(EDITED_LISTS)
  // Delay the unrun notice until the next input is in flight.
  const journal = rig!.journal()
  const settle = journal.settleLateDispatch.bind(journal)
  const dispatched = Promise.withResolvers<void>()
  journal.settleLateDispatch = async (input) => {
    const result = await settle(input)
    if (input.clientMessageId === id) {
      await dispatched.promise
    }
    return result
  }
  expect((await rig!.stop()).ok).toBe(true)
  await eventually(() => expect(rig!.store.getRecord(SESSION)?.lease.claimStatus).toBe('released'))
  lists.work = { key: '3', text: 'Deploy' }
  rig!.dispatch.mockImplementationOnce(async () => {
    dispatched.resolve()
    await rig!.submission(id)
    await rig!.host.serialize(SESSION, async () => {})
    return { state: 'admitted' as const }
  })
  expectOnlyList(await chat.sendAndComplete(textMsg('Next')), 'Deploy', 'Echo')
  await settled
  expectOnlyList(await chat.sendAndComplete(textMsg('Recover')), 'Echo', 'Deploy')
  await unrun()
  expect(await chat.sendAndComplete(textMsg('Again'))).toBe('Again')
})

it('keeps first-run rules for the owner when kickoff is refused and an automation completes first', async () => {
  const chat = await setupWiredBotChat({ soul: SOUL_V1, firstRun: true })
  rig!.dispatch.mockResolvedValueOnce({
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), { surface: 'rejection' })
  })
  const kickoff = await deliver(
    rig!.host,
    rig!.host,
    BOT_ID,
    SESSION,
    BOT_CREATED_KICKOFF,
    'bot-created'
  )
  expect(kickoff.outcome).toMatchObject({
    kind: 'sent',
    submission: expect.objectContaining({ dispatchState: 'rejected' })
  })
  expect(chat.bot().firstRun).toBe(true)

  const autoTurn = await chat.sendAndComplete(
    textMsg('Run morning triage', {
      origin: 'automation-run',
      memorySource: 'automation:morning-triage'
    })
  )
  expect(autoTurn).not.toContain('## First run')

  const ownerTurn = await chat.sendAndComplete(textMsg('Hello!'))
  expect(ownerTurn).toContain('## First run')
})

it('does not resend partial Claude Edit or Codex diff SOUL.md self-edits, while still detecting external edits and reverts', async () => {
  const SOUL_V3 = '# Pip\n\nAdd rollback links to deploy summaries.\n'
  const SOUL_OUTSIDE = '# Pip\n\nPost updates in #release-status.\n'
  const chat = await setupWiredBotChat()
  await chat.sendAndComplete(textMsg('Warm up'))
  await chat.settleTurnEnd(1)

  // Claude partial Edit on SOUL.md: not resent next turn or after restart.
  await chat.sendAndComplete(textMsg('Refine soul with Edit'), {
    duringTurn: async (turnId) => {
      await chat.writeSoul(SOUL_V2)
      rig!.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-edit` },
        {
          kind: 'tool-call',
          name: 'Edit',
          state: 'completed',
          input: {
            file_path: join(chat.homeDir, 'SOUL.md'),
            old_string: 'Keep status updates to three lines.',
            new_string: 'Include the deploy SHA in every update.'
          }
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
  })
  await chat.settleTurnEnd(2)
  expect(await chat.sendAndComplete(textMsg('After Claude Edit'))).toBe('After Claude Edit')
  const historyAfterEdit = await rig!.host.history({ sessionId: SESSION, direction: 'tail' })
  expect(historyAfterEdit.ok).toBe(true)
  if (historyAfterEdit.ok) {
    expect(
      historyAfterEdit.page.items.some(
        ({ body }) => body.kind === 'status' && JSON.stringify(body).includes('soul')
      )
    ).toBe(false)
  }

  // External revert back to SOUL_V1 after partial self-edit is detected.
  await chat.writeSoul(SOUL_V1)
  const afterRevert = await chat.sendAndComplete(textMsg('After revert'))
  expect(afterRevert).toContain('Your SOUL.md was updated')
  expect(afterRevert).toContain(SOUL_V1.trim())
  await chat.settleTurnEnd(4)

  // Codex patch diff row on SOUL.md: not resent next turn, and external edit afterward still resends.
  await chat.sendAndComplete(textMsg('Refine soul with Codex patch'), {
    duringTurn: async (turnId) => {
      await chat.writeSoul(SOUL_V3)
      const patchHead = [
        '--- a/SOUL.md',
        '+++ b/SOUL.md',
        '@@ -3 +3 @@',
        '-Keep status updates to three lines.',
        '+Add rollback links to deploy summaries.'
      ].join('\n')
      rig!.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-diff` },
        {
          kind: 'diff',
          path: join(chat.homeDir, 'SOUL.md'),
          patch: {
            head: patchHead,
            byteLength: Buffer.byteLength(patchHead, 'utf8'),
            digest: 'a'.repeat(64),
            truncated: false
          }
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
  })
  await chat.settleTurnEnd(5)
  expect(await chat.sendAndComplete(textMsg('After Codex patch'))).toBe('After Codex patch')
  await chat.settleTurnEnd(6)

  await chat.writeSoul(SOUL_OUTSIDE)
  const afterOutside = await chat.sendAndComplete(textMsg('After outside edit'))
  expect(afterOutside).toContain('Your SOUL.md was updated')
  expect(afterOutside).toContain(SOUL_OUTSIDE.trim())
})
