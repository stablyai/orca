import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { commitAgentSessionFounding } from '../../runtime/agent-session/records/agent-session-founding-admission'
import {
  agentSessionInstructionsContext,
  recordAgentSessionInstructionsKey
} from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import { applyAgentSessionStoreMutation } from '../../runtime/agent-session/records/agent-session-store-mutation'
import type { AgentSessionStoreState } from '../../runtime/agent-session/records/agent-session-store-state'
import { botSessionInstructions } from '../chats/bot-session-instructions'
import { createBotTurnContext } from '../turns/bot-turn-context'
import { BotSharedLessonStore, BotSharedLessons } from './bot-shared-lesson-store'

const TEST_BOT_RECORD = {
  id: 'bot-b',
  name: 'Beta',
  agent: 'claude' as const,
  folderWorkspaceId: 'folder-bot-b',
  choices: BOT_WORK_CHOICE_DEFAULTS
}

const NULL_HOME_FS = {
  readText: async () => null,
  replaceText: async () => true,
  writeText: async () => true
}

function userMessage(text: string): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  }
}

function makeLaunchRecord(sessionId: string, providerHandleChain: unknown[] = []) {
  return {
    sessionId,
    provider: 'claude' as const,
    location: { workspaceId: 'folder:folder-bot-b', host: { kind: 'local' as const } },
    providerHandleChain,
    instructionsEachStart: false
  }
}

async function createDeliveryRig(cleanups: (() => Promise<void>)[], prefix: string) {
  const tempDir = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(() => rm(tempDir, { recursive: true, force: true }))
  const bots = [
    { id: 'bot-a', name: 'Alpha' },
    { id: 'bot-b', name: 'Beta' }
  ]
  const lessons = new BotSharedLessons({
    store: new BotSharedLessonStore(() => join(tempDir, 'bot-shared-lessons.json')),
    bots: () => bots,
    changed: () => undefined
  })
  const reader = { listApprovedForBot: (botId: string) => lessons.listApprovedForBot(botId) }
  return { tempDir, lessons, reader }
}

function makeStoreState(): AgentSessionStoreState {
  return {
    records: new Map(),
    operations: new Map(),
    retiredClaimKeys: [],
    unreadableRecords: new Map(),
    sessionTabs: null
  }
}

let forkOpSeq = 1

function makeForkReserveRequest(
  sessionId: string,
  sourceSessionId: string,
  options: { portable?: boolean; adoptedNativeId?: string } = {}
) {
  const now = 1_700_000_002_000
  const operationId = `${now}-${String(forkOpSeq++).padStart(32, '0')}`
  return {
    sessionId,
    location: {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: 'folder-bot-b',
      workspaceKind: 'folder' as const
    },
    provider: 'claude' as const,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/user/.claude' },
    forkedFrom: {
      sessionId: sourceSessionId,
      itemId: 'item-1',
      childBoundary: { kind: 'start' as const },
      ...(options.portable ? { portable: true as const } : {})
    },
    ...(options.adoptedNativeId
      ? {
          adoptedHandleLink: {
            linkId: `link-${sessionId}`,
            origin: 'adopted' as const,
            mintedAtFence: 1,
            observedAt: now,
            handle: claudeProviderHandle(options.adoptedNativeId, null)
          }
        }
      : {}),
    expectedFence: null,
    spawnToken: `spawn-${sessionId}`,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'pid-absent' as const },
    operation: {
      callerKey: 'caller-1',
      operationId,
      fingerprint: `fp-${sessionId}`
    },
    now
  }
}

function foundFork(
  state: AgentSessionStoreState,
  sessionId: string,
  sourceSessionId: string,
  options: { portable?: boolean; adoptedNativeId?: string } = {}
) {
  return commitAgentSessionFounding(
    state,
    makeForkReserveRequest(sessionId, sourceSessionId, options)
  ).record
}

describe('Shared lessons delivery across forked chats and uncertain sends', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('carries unknown shared-lessons state into native and portable forks while keeping never-had-lessons forks silent', async () => {
    const { tempDir, lessons, reader } = await createDeliveryRig(cleanups, 'orca-lessons-fork-')
    const proposed = await lessons.propose({
      title: 'Check fork history',
      whenToUse: 'Continuing forked chats',
      body: 'Verify inherited guidance.',
      sourceBotId: 'bot-a'
    })
    await lessons.approve({ lessonId: proposed.id, targetBotIds: ['bot-b'] })

    const sourceCtx = createBotTurnContext(NULL_HOME_FS)
    sourceCtx.setSharedLessons?.(reader)
    const sourceId = 'orca_session_id:sess-fork-src'
    await botSessionInstructions(
      sourceCtx,
      [TEST_BOT_RECORD],
      makeLaunchRecord(sourceId),
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    const sourceLaunched = sourceCtx.launchedInstructions?.(sourceId)
    expect(sourceLaunched?.botContextKeys?.sharedLessons).toBeTruthy()

    const store = makeStoreState()
    store.records.set(sourceId, {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: sourceId })),
      instructionsKey: sourceLaunched?.key,
      openedInstructionsKey: sourceLaunched?.key,
      botContextKeys: sourceLaunched?.botContextKeys
    })

    // Native fork (adopted handle chain) and portable fork (empty chain) both inherit '?'.
    const nativeFork = foundFork(store, 'orca_session_id:sess-fork-native', sourceId, {
      adoptedNativeId: 'provider-fork-native'
    })
    const portableFork = foundFork(store, 'orca_session_id:sess-fork-portable', sourceId, {
      portable: true
    })
    expect(nativeFork.botContextKeys).toEqual({ sharedLessons: '?' })
    expect(portableFork.botContextKeys).toEqual({ sharedLessons: '?' })

    // Adopted fork-boundary mutation also carries '?' when source had shared lessons.
    const boundaryChildId = 'orca_session_id:sess-fork-boundary'
    store.records.set(
      boundaryChildId,
      agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: boundaryChildId }))
    )
    applyAgentSessionStoreMutation(
      store,
      {
        kind: 'fork-boundary',
        sessionId: boundaryChildId,
        forkedFrom: { sessionId: sourceId, itemId: 'item-1', childBoundary: { kind: 'start' } }
      },
      2_500
    )
    expect(store.records.get(boundaryChildId)?.botContextKeys).toEqual({ sharedLessons: '?' })

    // Owner withdraws last approved lesson before either fork takes its first turn.
    await lessons.withdraw(proposed.id)

    const nativeCtx = createBotTurnContext(NULL_HOME_FS)
    nativeCtx.setSharedLessons?.(reader)
    await botSessionInstructions(
      nativeCtx,
      [TEST_BOT_RECORD],
      {
        ...makeLaunchRecord(nativeFork.sessionId, nativeFork.providerHandleChain),
        instructionsKey: sourceLaunched?.key,
        botContextKeys: nativeFork.botContextKeys
      },
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    const nativeTurn = await nativeCtx.plan(
      nativeFork.sessionId,
      userMessage('First native fork turn'),
      undefined,
      'msg-fn1'
    )
    expect(nativeTurn?.text).toContain('no approved shared lessons')
    nativeTurn?.given({ instructionsRecorded: true })
    expect(
      await nativeCtx.plan(
        nativeFork.sessionId,
        userMessage('Second native fork turn'),
        undefined,
        'msg-fn2'
      )
    ).toBeNull()

    const portableCtx = createBotTurnContext(NULL_HOME_FS)
    portableCtx.setSharedLessons?.(reader)
    await botSessionInstructions(
      portableCtx,
      [TEST_BOT_RECORD],
      {
        ...makeLaunchRecord(portableFork.sessionId, []),
        botContextKeys: portableFork.botContextKeys
      },
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    expect(
      portableCtx.launchedInstructions?.(portableFork.sessionId)?.botContextKeys?.sharedLessons
    ).toBe('?')
    const portableTurn = await portableCtx.plan(
      portableFork.sessionId,
      userMessage('First portable fork turn'),
      undefined,
      'msg-fp1'
    )
    expect(portableTurn?.text).toContain('no approved shared lessons')
    portableTurn?.given({ instructionsRecorded: true })
    expect(
      await portableCtx.plan(
        portableFork.sessionId,
        userMessage('Second portable fork turn'),
        undefined,
        'msg-fp2'
      )
    ).toBeNull()

    // Control: forks of a session that never had shared lessons remain silent.
    const quietSourceId = 'orca_session_id:sess-fork-quiet-src'
    store.records.set(quietSourceId, {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: quietSourceId })),
      botContextKeys: { soul: 'soul-hash', memory: 'memory-hash' }
    })
    const quietNative = foundFork(store, 'orca_session_id:sess-fork-quiet-native', quietSourceId, {
      adoptedNativeId: 'provider-fork-quiet'
    })
    const quietPortable = foundFork(
      store,
      'orca_session_id:sess-fork-quiet-portable',
      quietSourceId,
      { portable: true }
    )
    expect(quietNative.botContextKeys).toBeUndefined()
    expect(quietPortable.botContextKeys).toBeUndefined()

    const quietCtx = createBotTurnContext(NULL_HOME_FS)
    quietCtx.setSharedLessons?.(reader)
    await botSessionInstructions(
      quietCtx,
      [TEST_BOT_RECORD],
      {
        ...makeLaunchRecord(quietNative.sessionId, quietNative.providerHandleChain),
        instructionsKey: sourceLaunched?.key
      },
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    const quietNativeTurn = await quietCtx.plan(
      quietNative.sessionId,
      userMessage('Quiet native'),
      undefined,
      'msg-qn'
    )
    expect(quietNativeTurn?.text ?? '').not.toContain('shared lessons')
    expect(quietNativeTurn?.botContextKeys?.sharedLessons).toBeUndefined()

    await botSessionInstructions(
      quietCtx,
      [TEST_BOT_RECORD],
      makeLaunchRecord(quietPortable.sessionId, []),
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    expect(
      quietCtx.launchedInstructions?.(quietPortable.sessionId)?.botContextKeys?.sharedLessons
    ).toBeUndefined()
    const quietPortableTurn = await quietCtx.plan(
      quietPortable.sessionId,
      userMessage('Quiet portable'),
      undefined,
      'msg-qp'
    )
    expect(quietPortableTurn?.text ?? '').toBe('')
  })

  it('marks shared-lessons state unknown on uncertain delivery with or without recent-chats lists and leaves it unchanged when no lesson update was planned', async () => {
    const { tempDir, lessons, reader } = await createDeliveryRig(
      cleanups,
      'orca-lessons-uncertain-'
    )

    // Case 1: lessonsNow without lists -> uncertain() sets live sharedLessons=null and returns { sharedLessons: '?' }.
    const ctxNoLists = createBotTurnContext(NULL_HOME_FS)
    ctxNoLists.setSharedLessons?.(reader)
    const sess1 = makeLaunchRecord('orca_session_id:sess-unc-1')
    await botSessionInstructions(
      ctxNoLists,
      [TEST_BOT_RECORD],
      sess1,
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    const launched1 = ctxNoLists.launchedInstructions?.(sess1.sessionId)

    const l1 = await lessons.propose({
      title: 'Handle uncertain receipt writes',
      whenToUse: 'Persisting turn receipts',
      body: 'Mark state unknown on uncertain send.',
      sourceBotId: 'bot-a'
    })
    await lessons.approve({ lessonId: l1.id, targetBotIds: ['bot-b'] })

    const plan1 = await ctxNoLists.plan(
      sess1.sessionId,
      userMessage('First catalog send'),
      undefined,
      'msg-u1'
    )
    expect(plan1?.text).toContain(l1.id)
    const uncertainKeys1 = plan1?.uncertain?.()
    expect(uncertainKeys1).toEqual({ sharedLessons: '?' })

    // Verify receipt persistence via recordAgentSessionInstructionsKey records { sharedLessons: '?' }.
    const baseRecord = {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: sess1.sessionId })),
      instructionsKey: launched1?.key,
      botContextKeys: launched1?.botContextKeys
    }
    const persisted = recordAgentSessionInstructionsKey(baseRecord, {
      sessionId: sess1.sessionId,
      fence: baseRecord.lease.runtimeFence,
      botContextKeys: uncertainKeys1,
      context: agentSessionInstructionsContext(baseRecord)
    })
    expect(persisted.botContextKeys?.sharedLessons).toBe('?')

    // Owner withdraws last lesson -> next turn MUST emit clearing notice, then stay silent.
    await lessons.withdraw(l1.id)
    const clearTurn = await ctxNoLists.plan(
      sess1.sessionId,
      userMessage('After uncertain send and withdraw'),
      undefined,
      'msg-u2'
    )
    expect(clearTurn?.text).toContain('no approved shared lessons')
    clearTurn?.given({ instructionsRecorded: true })
    expect(
      await ctxNoLists.plan(sess1.sessionId, userMessage('Silent'), undefined, 'msg-u3')
    ).toBeNull()

    // Case 2: only lists (no lessonsNow) -> uncertain() omits sharedLessons and keeps lesson state silent.
    // Case 3: both lists AND lessonsNow -> uncertain() updates & returns both keys.
    let recentLists: { chats: { text: string; key: string } } | null = {
      chats: { text: '[Orca: recent chats]', key: 'digest-1' }
    }
    const ctxWithLists = createBotTurnContext(
      NULL_HOME_FS,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => recentLists
    )
    ctxWithLists.setSharedLessons?.(reader)
    const sess2 = makeLaunchRecord('orca_session_id:sess-unc-2')
    await botSessionInstructions(
      ctxWithLists,
      [TEST_BOT_RECORD],
      sess2,
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )

    const listsOnlyPlan = await ctxWithLists.plan(
      sess2.sessionId,
      userMessage('Lists only'),
      undefined,
      'msg-ul1'
    )
    const listsOnlyKeys = listsOnlyPlan?.uncertain?.()
    expect(listsOnlyKeys).toHaveProperty('recentChats')
    expect(listsOnlyKeys).not.toHaveProperty('sharedLessons')
    recentLists = null
    const stillNoLessonsTurn = await ctxWithLists.plan(
      sess2.sessionId,
      userMessage('Still no lessons'),
      undefined,
      'msg-ul2'
    )
    expect(stillNoLessonsTurn?.text ?? '').toBe('')

    recentLists = { chats: { text: '[Orca: recent chats v2]', key: 'digest-2' } }
    const l2 = await lessons.propose({
      title: 'Combine uncertain keys',
      whenToUse: 'Combining turn updates',
      body: 'Keep recentChats and sharedLessons independent.',
      sourceBotId: 'bot-a'
    })
    await lessons.approve({ lessonId: l2.id, targetBotIds: ['bot-b'] })
    const bothPlan = await ctxWithLists.plan(
      sess2.sessionId,
      userMessage('Both lists and lessons'),
      undefined,
      'msg-ul3'
    )
    const bothKeys = bothPlan?.uncertain?.()
    expect(bothKeys).toMatchObject({ recentChats: expect.any(String), sharedLessons: '?' })
    await lessons.withdraw(l2.id)
    recentLists = null
    const clearAfterBoth = await ctxWithLists.plan(
      sess2.sessionId,
      userMessage('Clear after both'),
      undefined,
      'msg-ul4'
    )
    expect(clearAfterBoth?.text).toContain('no approved shared lessons')
  })

  it('marks shared-lessons state unknown when compaction races with an in-flight lesson send, while keeping non-lesson and relaunched sessions untouched', async () => {
    const { tempDir, lessons, reader } = await createDeliveryRig(
      cleanups,
      'orca-lessons-compact-race-'
    )
    const l1 = await lessons.propose({
      title: 'Handle compaction races',
      whenToUse: 'Handling in-flight sends',
      body: 'Mark state unknown when compaction races.',
      sourceBotId: 'bot-a'
    })

    // Case 1: compaction during in-flight lesson send + accepted (given) + withdrawal -> emits clearing notice.
    const ctxGiven = createBotTurnContext(NULL_HOME_FS)
    ctxGiven.setSharedLessons?.(reader)
    const sessGiven = makeLaunchRecord('orca_session_id:sess-cr-given')
    await botSessionInstructions(
      ctxGiven,
      [TEST_BOT_RECORD],
      sessGiven,
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    await lessons.approve({ lessonId: l1.id, targetBotIds: ['bot-b'] })
    const inFlightGiven = await ctxGiven.plan(
      sessGiven.sessionId,
      userMessage('In flight before compaction'),
      undefined,
      'msg-cr1'
    )
    expect(inFlightGiven?.text).toContain(l1.id)
    ctxGiven.compacted?.(sessGiven.sessionId)
    inFlightGiven?.given({ instructionsRecorded: false })

    // Still approved -> next turn resends the approved lesson catalog so post-compaction context has it.
    const resendWhileApproved = await ctxGiven.plan(
      sessGiven.sessionId,
      userMessage('Still approved after compaction'),
      undefined,
      'msg-cr1b'
    )
    expect(resendWhileApproved?.text).toContain(l1.id)
    // Now test the withdrawal path directly without committing resendWhileApproved:
    await lessons.withdraw(l1.id)
    const clearAfterGiven = await ctxGiven.plan(
      sessGiven.sessionId,
      userMessage('Withdrawn after compaction + given'),
      undefined,
      'msg-cr2'
    )
    expect(clearAfterGiven?.text).toContain('no approved shared lessons')
    clearAfterGiven?.given({ instructionsRecorded: true })
    expect(
      await ctxGiven.plan(sessGiven.sessionId, userMessage('Quiet'), undefined, 'msg-cr3')
    ).toBeNull()

    // Case 2: compaction during in-flight lesson send + uncertain + withdrawal -> returns '?' and emits clearing notice.
    const l2 = await lessons.propose({
      title: 'Handle uncertain compaction race',
      whenToUse: 'Uncertain sends during compaction',
      body: 'Return unknown key on uncertain settle.',
      sourceBotId: 'bot-a'
    })
    const ctxUnc = createBotTurnContext(NULL_HOME_FS)
    ctxUnc.setSharedLessons?.(reader)
    const sessUnc = makeLaunchRecord('orca_session_id:sess-cr-unc')
    await botSessionInstructions(
      ctxUnc,
      [TEST_BOT_RECORD],
      sessUnc,
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    await lessons.approve({ lessonId: l2.id, targetBotIds: ['bot-b'] })
    const inFlightUnc = await ctxUnc.plan(
      sessUnc.sessionId,
      userMessage('In flight uncertain'),
      undefined,
      'msg-cru1'
    )
    ctxUnc.compacted?.(sessUnc.sessionId)
    expect(inFlightUnc?.uncertain?.()).toEqual({ sharedLessons: '?' })

    await lessons.withdraw(l2.id)
    const clearAfterUnc = await ctxUnc.plan(
      sessUnc.sessionId,
      userMessage('Withdrawn after compaction + uncertain'),
      undefined,
      'msg-cru2'
    )
    expect(clearAfterUnc?.text).toContain('no approved shared lessons')
    clearAfterUnc?.given({ instructionsRecorded: true })
    expect(
      await ctxUnc.plan(sessUnc.sessionId, userMessage('Quiet'), undefined, 'msg-cru3')
    ).toBeNull()

    // Case 3 (control): compaction during a non-lesson turn on empty-catalog session keeps zero overhead.
    let recentLists: { chats: { text: string; key: string } } | null = {
      chats: { text: '[Orca: chats]', key: 'k1' }
    }
    const ctxQuiet = createBotTurnContext(
      NULL_HOME_FS,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => recentLists
    )
    ctxQuiet.setSharedLessons?.(reader)
    const sessQuiet = makeLaunchRecord('orca_session_id:sess-cr-quiet')
    await botSessionInstructions(
      ctxQuiet,
      [TEST_BOT_RECORD],
      sessQuiet,
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    const nonLessonPlan = await ctxQuiet.plan(
      sessQuiet.sessionId,
      userMessage('No lesson update'),
      undefined,
      'msg-crq1'
    )
    ctxQuiet.compacted?.(sessQuiet.sessionId)
    expect(nonLessonPlan?.uncertain?.()).toBeUndefined()
    nonLessonPlan?.given({ instructionsRecorded: false })
    recentLists = null
    const quietAfterCompact = await ctxQuiet.plan(
      sessQuiet.sessionId,
      userMessage('Still silent'),
      undefined,
      'msg-crq2'
    )
    expect(quietAfterCompact?.text ?? '').not.toContain('shared lessons')

    // Case 4 (control): fresh non-resumed relaunch (/clear) is NOT polluted by a stale pre-clear lesson send.
    const l3 = await lessons.propose({
      title: 'Pre-clear lesson',
      whenToUse: 'Before clear',
      body: 'Should not pollute cleared chat.',
      sourceBotId: 'bot-a'
    })
    await lessons.approve({ lessonId: l3.id, targetBotIds: ['bot-b'] })
    const sessCleared = makeLaunchRecord('orca_session_id:sess-cr-cleared')
    await botSessionInstructions(
      ctxGiven,
      [TEST_BOT_RECORD],
      sessCleared,
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    await lessons.withdraw(l3.id)
    const preClearPlan = await ctxGiven.plan(
      sessCleared.sessionId,
      userMessage('Pre-clear send'),
      undefined,
      'msg-crc1'
    )
    // Fresh non-resumed relaunch (e.g. /clear) with 0 lessons:
    await botSessionInstructions(
      ctxGiven,
      [TEST_BOT_RECORD],
      sessCleared,
      tempDir,
      null,
      NULL_HOME_FS,
      reader
    )
    expect(preClearPlan?.uncertain?.()).toBeUndefined()
    preClearPlan?.given({ instructionsRecorded: false })
    const postClearTurn = await ctxGiven.plan(
      sessCleared.sessionId,
      userMessage('Post-clear turn'),
      undefined,
      'msg-crc2'
    )
    expect(postClearTurn?.text ?? '').toBe('')
  })
})
