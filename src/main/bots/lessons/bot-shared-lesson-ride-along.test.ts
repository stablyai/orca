import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionBotContextKeys,
  AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { createStructuredAgentSessionRanRecorder } from '../../native-chat/agent-session-wire/options/structured-agent-session-ran-options'
import { structuredAgentSessionRideAlong } from '../../native-chat/agent-session-wire/structured-agent-session-ride-along'
import {
  agentSessionInstructionsContext,
  recordAgentSessionInstructionsKey,
  withCompactedAgentSessionContext
} from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import { botSessionInstructions } from '../chats/bot-session-instructions'
import { createBotTurnContext } from '../turns/bot-turn-context'
import { BotSharedLessonStore, BotSharedLessons } from './bot-shared-lesson-store'
import { EMPTY_SHARED_LESSONS_KEY } from './bot-turn-shared-lessons'

const TEST_BOT_RECORD = {
  id: 'bot-b',
  name: 'Beta',
  agent: 'claude' as const,
  folderWorkspaceId: 'folder-bot-b',
  choices: BOT_WORK_CHOICE_DEFAULTS
}

function userMessage(text: string): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  }
}

function blocksText(blocks: AgentJournalMessageItem['blocks']): string {
  return blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
}

let msgSeq = 0
function makeSubmission(): AgentJournalSubmission {
  msgSeq += 1
  return {
    clientMessageId: `ride-msg-${msgSeq}`,
    fence: 7,
    payloadFingerprint: `fp-${msgSeq}`,
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    source: { kind: 'user' },
    submittedAt: msgSeq,
    resolvedAt: null
  }
}

async function createRideAlongHarness(sessionId: string) {
  const tempDir = await mkdtemp(join(tmpdir(), 'orca-lessons-ride-along-'))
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

  let soulText: string | null = 'Be brief.'
  const fs = {
    readText: async (path: string) => (path.endsWith('SOUL.md') ? soulText : null),
    replaceText: async () => true,
    writeText: async () => true
  }
  const turnContext = createBotTurnContext(fs)
  turnContext.setSharedLessons?.(reader)

  const emptyChain: unknown[] = []
  await botSessionInstructions(
    turnContext,
    [TEST_BOT_RECORD],
    {
      sessionId,
      provider: 'claude',
      location: { workspaceId: 'folder:folder-bot-b' },
      providerHandleChain: emptyChain,
      instructionsEachStart: false
    },
    tempDir,
    null,
    fs,
    reader
  )
  const launched = turnContext.launchedInstructions?.(sessionId)
  let record: AgentSessionRecord = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId })),
    instructionsKey: launched?.key,
    openedInstructionsKey: launched?.key,
    botContextKeys: launched?.botContextKeys
  }
  const journal = {
    appendItem: async () => ({
      cursor: { epoch: 'test-epoch', sequence: 1 },
      itemId: 'item-1',
      revision: 1
    }),
    reads: {
      automationResultNotes: async () => ({
        sessionId,
        cursor: { epoch: 'test-epoch', sequence: 0 },
        items: [],
        submissions: []
      }),
      usageLimitedWorkflows: async () => []
    }
  }

  const calls: {
    key: string | undefined
    context: string
    botContextKeys: AgentSessionBotContextKeys | undefined
  }[] = []

  const makeRecorder = (
    behavior: (callIndex: number, keys?: AgentSessionBotContextKeys) => 'ok' | 'false' | 'throw'
  ) => {
    let callIndex = 0
    const instructions = async (
      key: string | undefined,
      instructionsContext: string,
      botContextKeys?: AgentSessionBotContextKeys
    ): Promise<boolean> => {
      callIndex += 1
      calls.push({ key, context: instructionsContext, botContextKeys })
      const mode = behavior(callIndex, botContextKeys)
      if (mode === 'throw') {
        throw new Error('simulated store write failure')
      }
      if (mode === 'false') {
        return false
      }
      record = recordAgentSessionInstructionsKey(record, {
        sessionId,
        fence: record.lease.runtimeFence,
        key,
        botContextKeys,
        context: instructionsContext
      })
      return true
    }
    return Object.assign(async () => undefined, {
      prepareInput: () => undefined,
      modelCommand: () => undefined,
      checkpoint: () => undefined,
      instructions
    })
  }

  return {
    tempDir,
    lessons,
    reader,
    fs,
    turnContext,
    journal,
    calls,
    getRecord: () => record,
    setRecord: (next: AgentSessionRecord) => {
      record = next
    },
    setSoul: (next: string) => {
      soulText = next
    },
    makeRecorder,
    close: async () => {
      await rm(tempDir, { recursive: true, force: true })
    }
  }
}

describe('Pre-send shared-lessons durability in structuredAgentSessionRideAlong', () => {
  it('persists sharedLessons "?" before sending so a failed post-send receipt plus restart still delivers a clearing notice (with or without compaction)', async () => {
    for (const withCompaction of [false, true]) {
      const sessionId = withCompaction ? 'ride-fail-post-compact' : 'ride-fail-post-plain'
      const rig = await createRideAlongHarness(sessionId)
      try {
        expect(rig.getRecord().botContextKeys?.sharedLessons).toBeUndefined()

        const lesson = await rig.lessons.propose({
          title: 'Guard post-send receipt failures',
          whenToUse: 'Persisting turn context',
          body: 'Write unknown marker before sending catalog.',
          sourceBotId: 'bot-a'
        })
        await rig.lessons.approve({ lessonId: lesson.id, targetBotIds: ['bot-b'] })

        // Call 1 (pre-send '?') succeeds; call 2 (post-send taken) returns false.
        const recorder = rig.makeRecorder((n) => (n === 1 ? 'ok' : 'false'))
        const body = userMessage('Start task')
        const ride = structuredAgentSessionRideAlong(
          {
            sessionId,
            journal: rig.journal,
            turnContext: rig.turnContext,
            record: rig.getRecord,
            recordRanOptions: recorder
          },
          makeSubmission(),
          body
        )
        await ride.claim(7, AGENT_JOURNAL_THREAD_SCOPE, true)
        expect(rig.getRecord().botContextKeys?.sharedLessons).toBe('?')

        const outgoing = ride.outgoing(body)
        expect(blocksText(outgoing.blocks)).toContain(lesson.id)

        if (withCompaction) {
          rig.turnContext.compacted?.(sessionId, rig.getRecord().botContextKeys)
          rig.setRecord(withCompactedAgentSessionContext(rig.getRecord()))
        }

        await ride.taken(7)
        // Durable state MUST still hold '?' after failed post-send receipt.
        expect(rig.getRecord().botContextKeys?.sharedLessons).toBe('?')

        // Host restarts and owner withdraws the lesson -> resumed session emits clearing notice once.
        await rig.lessons.withdraw(lesson.id)
        const restartedCtx = createBotTurnContext(rig.fs)
        restartedCtx.setSharedLessons?.(rig.reader)
        await botSessionInstructions(
          restartedCtx,
          [TEST_BOT_RECORD],
          {
            sessionId,
            provider: 'claude',
            instructionsKey: rig.getRecord().instructionsKey,
            botContextKeys: rig.getRecord().botContextKeys,
            location: { workspaceId: 'folder:folder-bot-b' },
            providerHandleChain: rig.getRecord().providerHandleChain,
            instructionsEachStart: false
          },
          rig.tempDir,
          null,
          rig.fs,
          rig.reader
        )
        const clearTurn = await restartedCtx.plan(
          sessionId,
          userMessage('After restart'),
          undefined,
          'msg-after-restart'
        )
        expect(clearTurn?.text).toContain('no approved shared lessons')
        clearTurn?.given({ instructionsRecorded: true })
        const nextTurn = await restartedCtx.plan(
          sessionId,
          userMessage('Quiet after clear'),
          undefined,
          'msg-after-clear'
        )
        expect(nextTurn?.text ?? '').not.toContain('shared lessons')
      } finally {
        await rig.close()
      }
    }
  })

  it('omits the lesson update when pre-send "?" write fails (false or throw) while preserving other updates, then delivers once store recovers', async () => {
    for (const failureMode of ['false', 'throw'] as const) {
      const sessionId = `ride-presend-fail-${failureMode}`
      const rig = await createRideAlongHarness(sessionId)
      try {
        const lesson = await rig.lessons.propose({
          title: 'Do not send unrecorded catalog',
          whenToUse: 'Handling store failures',
          body: 'Skip catalog when pre-send marker fails.',
          sourceBotId: 'bot-a'
        })
        await rig.lessons.approve({ lessonId: lesson.id, targetBotIds: ['bot-b'] })
        rig.setSoul('Be extra concise.')

        const failingBody = userMessage('Keep my message')
        const failingRide = structuredAgentSessionRideAlong(
          {
            sessionId,
            journal: rig.journal,
            turnContext: rig.turnContext,
            record: rig.getRecord,
            recordRanOptions: rig.makeRecorder(() => failureMode)
          },
          makeSubmission(),
          failingBody
        )
        await failingRide.claim(7, AGENT_JOURNAL_THREAD_SCOPE, true)
        const outgoing = failingRide.outgoing(failingBody)

        // User words and SOUL.md standing update survive; lesson catalog is omitted from both blocks and standing.
        expect(blocksText(outgoing.blocks)).toContain('Keep my message')
        expect(blocksText(outgoing.blocks)).toContain('Be extra concise.')
        expect(blocksText(outgoing.blocks)).not.toContain(lesson.id)
        expect(outgoing.standing?.text).toContain('Be extra concise.')
        expect(blocksText(outgoing.standing?.blocks ?? [])).not.toContain(lesson.id)

        await failingRide.taken(7).catch(() => undefined)
        expect(rig.getRecord().botContextKeys?.sharedLessons).toBeUndefined()

        // Store recovers on next turn -> pre-send writes '?' and taken overwrites with catalog hash.
        rig.calls.length = 0
        const recoveredBody = userMessage('Store recovered')
        const recoveredRide = structuredAgentSessionRideAlong(
          {
            sessionId,
            journal: rig.journal,
            turnContext: rig.turnContext,
            record: rig.getRecord,
            recordRanOptions: rig.makeRecorder(() => 'ok')
          },
          makeSubmission(),
          recoveredBody
        )
        await recoveredRide.claim(7, AGENT_JOURNAL_THREAD_SCOPE, true)
        expect(rig.calls[0]?.botContextKeys).toEqual({ sharedLessons: '?' })
        const recoveredOutgoing = recoveredRide.outgoing(recoveredBody)
        expect(blocksText(recoveredOutgoing.blocks)).toContain(lesson.id)
        await recoveredRide.taken(7)
        const finalHash = rig.getRecord().botContextKeys?.sharedLessons
        expect(finalHash).toBeTruthy()
        expect(finalHash).not.toBe('?')
        expect(finalHash).not.toBe(EMPTY_SHARED_LESSONS_KEY)
        expect(rig.calls[1]?.botContextKeys?.sharedLessons).toBe(finalHash)
      } finally {
        await rig.close()
      }
    }

    // Re-introduction after prior withdrawal (durable sharedLessons === EMPTY_SHARED_LESSONS_KEY) also guards pre-send,
    // and lessons-only turns omit cleanly without touching the user message.
    const reintroId = 'ride-reintro-fail'
    const reintroRig = await createRideAlongHarness(reintroId)
    try {
      reintroRig.setRecord({
        ...reintroRig.getRecord(),
        botContextKeys: {
          ...reintroRig.getRecord().botContextKeys,
          sharedLessons: EMPTY_SHARED_LESSONS_KEY
        }
      })
      const reintroLesson = await reintroRig.lessons.propose({
        title: 'Reintroduced lesson',
        whenToUse: 'Re-enabling lessons',
        body: 'Guard re-introduction too.',
        sourceBotId: 'bot-a'
      })
      await reintroRig.lessons.approve({ lessonId: reintroLesson.id, targetBotIds: ['bot-b'] })
      const reintroBody = userMessage('Reintro turn')
      const reintroRide = structuredAgentSessionRideAlong(
        {
          sessionId: reintroId,
          journal: reintroRig.journal,
          turnContext: reintroRig.turnContext,
          record: reintroRig.getRecord,
          recordRanOptions: reintroRig.makeRecorder(() => 'false')
        },
        makeSubmission(),
        reintroBody
      )
      await reintroRide.claim(7, AGENT_JOURNAL_THREAD_SCOPE, true)
      expect(reintroRide.outgoing(reintroBody)).toBe(reintroBody)
      await reintroRide.taken(7)
      expect(reintroRig.getRecord().botContextKeys?.sharedLessons).toBe(EMPTY_SHARED_LESSONS_KEY)
    } finally {
      await reintroRig.close()
    }
  })

  it('does not block clearing notices or add writes on non-lesson turns, and verifies ran-options instructions return semantics', async () => {
    const sessionId = 'ride-zero-overhead'
    const rig = await createRideAlongHarness(sessionId)
    try {
      const quietBody = userMessage('No lessons here')
      const quietRide = structuredAgentSessionRideAlong(
        {
          sessionId,
          journal: rig.journal,
          turnContext: rig.turnContext,
          record: rig.getRecord,
          recordRanOptions: rig.makeRecorder(() => 'ok')
        },
        makeSubmission(),
        quietBody
      )
      await quietRide.claim(7, AGENT_JOURNAL_THREAD_SCOPE, true)
      expect(rig.calls).toEqual([])
      expect(rig.getRecord().botContextKeys?.sharedLessons).toBeUndefined()

      // A clearing notice is NEVER stripped even if store writes are currently failing.
      const lesson = await rig.lessons.propose({
        title: 'Clear even when store fails',
        whenToUse: 'Withdrawal during outage',
        body: 'Clearing notice must still deliver.',
        sourceBotId: 'bot-a'
      })
      await rig.lessons.approve({ lessonId: lesson.id, targetBotIds: ['bot-b'] })
      const deliverRide = structuredAgentSessionRideAlong(
        {
          sessionId,
          journal: rig.journal,
          turnContext: rig.turnContext,
          record: rig.getRecord,
          recordRanOptions: rig.makeRecorder(() => 'ok')
        },
        makeSubmission(),
        userMessage('Deliver first')
      )
      await deliverRide.claim(7, AGENT_JOURNAL_THREAD_SCOPE, true)
      await deliverRide.taken(7)

      await rig.lessons.withdraw(lesson.id)
      const clearBody = userMessage('Now withdrawn')
      const clearRide = structuredAgentSessionRideAlong(
        {
          sessionId,
          journal: rig.journal,
          turnContext: rig.turnContext,
          record: rig.getRecord,
          recordRanOptions: rig.makeRecorder(() => 'false')
        },
        makeSubmission(),
        clearBody
      )
      await clearRide.claim(7, AGENT_JOURNAL_THREAD_SCOPE, true)
      expect(blocksText(clearRide.outgoing(clearBody).blocks)).toContain(
        'no approved shared lessons'
      )
    } finally {
      await rig.close()
    }

    // Direct verification of createStructuredAgentSessionRanRecorder.instructions when key === undefined.
    let saved = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    let rejectNext = false
    const recorder = createStructuredAgentSessionRanRecorder(
      {
        deps: {
          store: {
            getRecord: () => saved,
            updateRecord: async (_id, command) => {
              if (rejectNext) {
                throw new Error('sqlite busy')
              }
              if (command.kind === 'instructions-key') {
                saved = recordAgentSessionInstructionsKey(saved, command.receipt)
              }
              return saved
            }
          },
          logger: { warn: () => undefined },
          agents: { definition: () => null }
        },
        sessions: new Map(),
        now: () => 0
      },
      sessionId,
      saved.lease.runtimeFence
    )

    const ctxKey = agentSessionInstructionsContext(saved)
    expect(await recorder.instructions?.(undefined, ctxKey, { sharedLessons: '?' })).toBe(true)
    expect(saved.botContextKeys?.sharedLessons).toBe('?')

    // Stale context -> recordAgentSessionInstructionsKey ignores the receipt -> returns false.
    expect(
      await recorder.instructions?.(undefined, '["other-context",null,null,null]', {
        sharedLessons: 'hash-new'
      })
    ).toBe(false)

    // Store rejection -> returns false.
    rejectNext = true
    expect(await recorder.instructions?.(undefined, ctxKey, { sharedLessons: 'hash-2' })).toBe(
      false
    )
  })
})
