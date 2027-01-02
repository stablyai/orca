import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BOT_SHARED_LESSON_LIMITS } from '#shared/bots/lessons/bot-shared-lesson'
import { formatBotSharedLessonsCatalog } from '#shared/bots/lessons/bot-shared-lesson-catalog'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  recordAgentSessionBotContextKeys,
  withCompactedAgentSessionContext
} from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import { botSessionInstructions } from '../chats/bot-session-instructions'
import { createBotTurnContext } from '../turns/bot-turn-context'
import { BotSharedLessonStore, BotSharedLessons } from './bot-shared-lesson-store'

function userMessage(text: string): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  }
}

describe('Context-efficient shared lessons delivery', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('emits nothing when a bot has zero approved lessons, and renders compact index without bodies when approved', () => {
    expect(formatBotSharedLessonsCatalog([])).toBeNull()

    const rendered = formatBotSharedLessonsCatalog([
      {
        id: 'les_1234',
        title: 'Avoid deformed hands',
        whenToUse: 'Generating portraits with hands',
        updatedAt: '2026-04-01T12:00:00.000Z'
      }
    ])

    expect(rendered).not.toBeNull()
    expect(rendered).toContain('les_1234')
    expect(rendered).toContain('Avoid deformed hands')
    expect(rendered).toContain('Generating portraits with hands')
    expect(rendered).toContain('orca bot lessons get')
    expect(rendered).toContain('orca bot lessons propose')
  })

  it('caps inline catalog entries deterministically and includes overflow guidance', () => {
    const entries = Array.from(
      { length: BOT_SHARED_LESSON_LIMITS.catalogInlineCap + 4 },
      (_, i) => ({
        id: `les_${String(i + 1).padStart(3, '0')}`,
        title: `Lesson #${i + 1}`,
        whenToUse: `Work kind #${i + 1}`,
        updatedAt: `2026-04-01T12:${String(i).padStart(2, '0')}:00.000Z`
      })
    )

    const rendered = formatBotSharedLessonsCatalog(entries)
    expect(rendered).not.toBeNull()
    expect(rendered).toContain(`les_${String(entries.length).padStart(3, '0')}`)
    expect(rendered).toContain('les_005')
    expect(rendered).not.toContain('les_004')
    expect(rendered).toContain('4 more approved lessons')
    expect(rendered).toContain('orca bot lessons list')
  })

  it('adds zero extra context lines at launch and on turns for 0 approved lessons, and updates/removes live across turns', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-lessons-delivery-'))
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }))

    const bots = [
      { id: 'bot-a', name: 'Alpha' },
      { id: 'bot-b', name: 'Beta' }
    ]
    let tick = Date.parse('2026-04-02T09:00:00.000Z')
    const lessons = new BotSharedLessons({
      store: new BotSharedLessonStore(() => join(tempDir, 'bot-shared-lessons.json')),
      bots: () => bots,
      changed: () => undefined,
      now: () => {
        tick += 1_000
        return new Date(tick)
      }
    })

    const fs = {
      readText: async () => null,
      replaceText: async () => true,
      writeText: async () => true
    }
    const turnContext = createBotTurnContext(fs)
    turnContext.setSharedLessons?.({
      listApprovedForBot: (botId) => lessons.listApprovedForBot(botId)
    })

    const botRecord = {
      id: 'bot-b',
      name: 'Beta',
      agent: 'claude' as const,
      folderWorkspaceId: 'folder-bot-b',
      choices: BOT_WORK_CHOICE_DEFAULTS
    }
    const launchRecord = {
      sessionId: 'orca_session_id:sess-beta',
      provider: 'claude' as const,
      location: { workspaceId: 'folder:folder-bot-b', host: { kind: 'local' as const } },
      providerHandleChain: [],
      instructionsEachStart: false
    }

    // 0 approved lessons -> preamble has no shared lessons section, and next turn plan is null.
    const preambleEmpty = await botSessionInstructions(
      turnContext,
      [botRecord],
      launchRecord,
      tempDir,
      null,
      fs,
      { listApprovedForBot: (botId) => lessons.listApprovedForBot(botId) }
    )
    expect(preambleEmpty).not.toBeNull()
    expect(preambleEmpty).not.toContain('Shared lessons')
    expect(preambleEmpty).not.toContain('bot lessons get')

    const turnEmpty = await turnContext.plan(
      launchRecord.sessionId,
      userMessage('Hello'),
      undefined,
      'msg-1'
    )
    expect(turnEmpty?.text ?? '').toBe('')
    turnEmpty?.given({ instructionsRecorded: true })

    // Propose a lesson (still pending -> still 0 extra lines).
    const secretBody = 'UNIQUE_SECRET_LESSON_BODY_THAT_MUST_NOT_APPEAR_INLINE'
    const proposed = await lessons.propose({
      title: 'Check dark mode contrast',
      whenToUse: 'Building UI themes',
      body: secretBody,
      sourceBotId: 'bot-a'
    })
    const turnPending = await turnContext.plan(
      launchRecord.sessionId,
      userMessage('Still pending'),
      undefined,
      'msg-2'
    )
    expect(turnPending).toBeNull()

    // Owner approves for bot-b -> next turn immediately receives compact index WITHOUT body!
    await lessons.approve({ lessonId: proposed.id, targetBotIds: ['bot-b'] })
    const turnApproved = await turnContext.plan(
      launchRecord.sessionId,
      userMessage('Now approved'),
      undefined,
      'msg-3'
    )
    expect(turnApproved?.text).toContain(proposed.id)
    expect(turnApproved?.text).toContain('Check dark mode contrast')
    expect(turnApproved?.text).toContain('Building UI themes')
    expect(turnApproved?.text).not.toContain(secretBody)
    turnApproved?.given({ instructionsRecorded: false })

    // Next turn with no change -> zero overhead!
    const turnUnchanged = await turnContext.plan(
      launchRecord.sessionId,
      userMessage('Unchanged'),
      undefined,
      'msg-4'
    )
    expect(turnUnchanged).toBeNull()

    // Owner edits the body only -> updatedAt bumps -> bot hears catalog updated without dumping body!
    const updatedSecretBody = 'UPDATED_SECRET_BODY_NEVER_INLINE'
    await lessons.update({ lessonId: proposed.id, body: updatedSecretBody })
    const turnBodyEdited = await turnContext.plan(
      launchRecord.sessionId,
      userMessage('After edit'),
      undefined,
      'msg-5'
    )
    expect(turnBodyEdited?.text).toContain(proposed.id)
    expect(turnBodyEdited?.text).not.toContain(updatedSecretBody)
    turnBodyEdited?.given({ instructionsRecorded: false })

    // Owner withdraws -> bot immediately hears removal notice, then returns to 0 overhead!
    await lessons.withdraw(proposed.id)
    const turnWithdrawn = await turnContext.plan(
      launchRecord.sessionId,
      userMessage('After withdraw'),
      undefined,
      'msg-6'
    )
    expect(turnWithdrawn?.text).toContain('no approved shared lessons')
    expect(turnWithdrawn?.text).not.toContain(proposed.id)
    turnWithdrawn?.given({ instructionsRecorded: false })

    const turnAfterWithdraw = await turnContext.plan(
      launchRecord.sessionId,
      userMessage('Quiet again'),
      undefined,
      'msg-7'
    )
    expect(turnAfterWithdraw).toBeNull()
  })

  it('delivers withdrawal clearing notice once after resuming a stopped or restarted session, without adding overhead to sessions that never had lessons', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-lessons-resume-'))
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }))

    const bots = [
      { id: 'bot-a', name: 'Alpha' },
      { id: 'bot-b', name: 'Beta' }
    ]
    let tick = Date.parse('2026-04-03T09:00:00.000Z')
    const lessons = new BotSharedLessons({
      store: new BotSharedLessonStore(() => join(tempDir, 'bot-shared-lessons.json')),
      bots: () => bots,
      changed: () => undefined,
      now: () => {
        tick += 1_000
        return new Date(tick)
      }
    })
    const reader = { listApprovedForBot: (botId: string) => lessons.listApprovedForBot(botId) }

    const fs = {
      readText: async () => null,
      replaceText: async () => true,
      writeText: async () => true
    }
    const botRecord = {
      id: 'bot-b',
      name: 'Beta',
      agent: 'claude' as const,
      folderWorkspaceId: 'folder-bot-b',
      choices: BOT_WORK_CHOICE_DEFAULTS
    }

    // Seed one approved lesson before initial fresh launch.
    const proposed = await lessons.propose({
      title: 'Keep PR titles concise',
      whenToUse: 'Opening pull requests',
      body: 'Use imperative mood.',
      sourceBotId: 'bot-a'
    })
    await lessons.approve({ lessonId: proposed.id, targetBotIds: ['bot-b'] })

    const turnContext = createBotTurnContext(fs)
    turnContext.setSharedLessons?.(reader)

    const emptyChain: unknown[] = []
    const freshRecord = {
      sessionId: 'orca_session_id:sess-resume-1',
      provider: 'claude' as const,
      location: { workspaceId: 'folder:folder-bot-b', host: { kind: 'local' as const } },
      providerHandleChain: emptyChain,
      instructionsEachStart: false
    }

    // Fresh launch delivers catalog in prompt.
    const freshPreamble = await botSessionInstructions(
      turnContext,
      [botRecord],
      freshRecord,
      tempDir,
      null,
      fs,
      reader
    )
    expect(freshPreamble).toContain(proposed.id)
    const launched = turnContext.launchedInstructions?.(freshRecord.sessionId)
    const launchedKeys = launched?.botContextKeys

    // Owner withdraws last lesson while session is stopped.
    await lessons.withdraw(proposed.id)

    // Case 1: Same-process resume (instructionsEachStart=false, nonempty providerHandleChain).
    await botSessionInstructions(
      turnContext,
      [botRecord],
      {
        ...freshRecord,
        providerHandleChain: [{ nativeId: 'conv-1' }],
        instructionsKey: launched?.key,
        botContextKeys: launchedKeys
      },
      tempDir,
      null,
      fs,
      reader
    )

    const firstResumedTurn = await turnContext.plan(
      freshRecord.sessionId,
      userMessage('Resume after withdraw'),
      undefined,
      'msg-r1'
    )
    expect(firstResumedTurn?.text).toContain('no approved shared lessons')
    firstResumedTurn?.given({ instructionsRecorded: true })

    // Next turn does NOT repeat the clearing notice.
    const secondResumedTurn = await turnContext.plan(
      freshRecord.sessionId,
      userMessage('After clearing'),
      undefined,
      'msg-r2'
    )
    expect(secondResumedTurn).toBeNull()

    // Case 2: Simulated host restart (fresh BotTurnContext, only persisted botContextKeys from initial launch).
    const restartedContext = createBotTurnContext(fs)
    restartedContext.setSharedLessons?.(reader)
    await botSessionInstructions(
      restartedContext,
      [botRecord],
      {
        ...freshRecord,
        providerHandleChain: [{ nativeId: 'conv-1' }],
        instructionsKey: launched?.key,
        botContextKeys: launchedKeys
      },
      tempDir,
      null,
      fs,
      reader
    )
    const restartedTurn = await restartedContext.plan(
      freshRecord.sessionId,
      userMessage('After host restart'),
      undefined,
      'msg-r3'
    )
    expect(restartedTurn?.text).toContain('no approved shared lessons')
    restartedTurn?.given({ instructionsRecorded: true })

    const restartedFollowUp = await restartedContext.plan(
      freshRecord.sessionId,
      userMessage('No repeat'),
      undefined,
      'msg-r4'
    )
    expect(restartedFollowUp).toBeNull()

    // Control: Resumed session that NEVER received a catalog emits zero lesson context.
    const neverHadContext = createBotTurnContext(fs)
    neverHadContext.setSharedLessons?.(reader)
    const neverSession = {
      ...freshRecord,
      sessionId: 'orca_session_id:sess-never-had',
      providerHandleChain: [{ nativeId: 'conv-2' }],
      instructionsKey: launched?.key,
      botContextKeys: launchedKeys
        ? { soul: launchedKeys.soul, memory: launchedKeys.memory }
        : undefined
    }
    await botSessionInstructions(
      neverHadContext,
      [botRecord],
      neverSession,
      tempDir,
      null,
      fs,
      reader
    )
    const neverTurn = await neverHadContext.plan(
      neverSession.sessionId,
      userMessage('Never had lessons'),
      undefined,
      'msg-n1'
    )
    expect(neverTurn).toBeNull()
  })

  it('recovers cleanly when launch shared-lessons lookup fails on fresh or resumed sessions', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-lessons-launch-fail-'))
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
    const proposed = await lessons.propose({
      title: 'Verify error boundaries',
      whenToUse: 'Handling async errors',
      body: 'Always surface or retry transient errors.',
      sourceBotId: 'bot-a'
    })
    await lessons.approve({ lessonId: proposed.id, targetBotIds: ['bot-b'] })

    const fs = {
      readText: async () => null,
      replaceText: async () => true,
      writeText: async () => true
    }
    const botRecord = {
      id: 'bot-b',
      name: 'Beta',
      agent: 'claude' as const,
      folderWorkspaceId: 'folder-bot-b',
      choices: BOT_WORK_CHOICE_DEFAULTS
    }

    let failLookup = true
    const flakyReader = {
      listApprovedForBot: async (botId: string) => {
        if (failLookup) {
          throw new Error('transient store read failure')
        }
        return lessons.listApprovedForBot(botId)
      }
    }

    const turnContext = createBotTurnContext(fs)
    turnContext.setSharedLessons?.(flakyReader)
    const emptyChain: unknown[] = []
    const record = {
      sessionId: 'orca_session_id:sess-flaky',
      provider: 'claude' as const,
      location: { workspaceId: 'folder:folder-bot-b', host: { kind: 'local' as const } },
      providerHandleChain: emptyChain,
      instructionsEachStart: false
    }

    // Launch lookup fails -> next successful turn still delivers the approved catalog!
    await botSessionInstructions(turnContext, [botRecord], record, tempDir, null, fs, flakyReader)
    failLookup = false
    const recoveredTurn = await turnContext.plan(
      record.sessionId,
      userMessage('Recovered after launch failure'),
      undefined,
      'msg-f1'
    )
    expect(recoveredTurn?.text).toContain(proposed.id)
    recoveredTurn?.given({ instructionsRecorded: false })

    // Withdraw lesson, then fail lookup on resumed launch -> next successful turn still emits clearing notice!
    await lessons.withdraw(proposed.id)
    failLookup = true
    await botSessionInstructions(
      turnContext,
      [botRecord],
      { ...record, providerHandleChain: [{ nativeId: 'conv-flaky' }] },
      tempDir,
      null,
      fs,
      flakyReader
    )
    failLookup = false
    const clearedTurn = await turnContext.plan(
      record.sessionId,
      userMessage('Recovered clearing notice'),
      undefined,
      'msg-f2'
    )
    expect(clearedTurn?.text).toContain('no approved shared lessons')
  })

  it('retains durable shared-lessons unknown evidence across compaction and host restart while keeping never-had-lessons sessions silent', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-lessons-compact-'))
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
    const fs = {
      readText: async () => null,
      replaceText: async () => true,
      writeText: async () => true
    }
    const botRecord = {
      id: 'bot-b',
      name: 'Beta',
      agent: 'claude' as const,
      folderWorkspaceId: 'folder-bot-b',
      choices: BOT_WORK_CHOICE_DEFAULTS
    }

    const proposed = await lessons.propose({
      title: 'Check lockfile diffs',
      whenToUse: 'Reviewing dependency PRs',
      body: 'Audit lockfile changes.',
      sourceBotId: 'bot-a'
    })
    await lessons.approve({ lessonId: proposed.id, targetBotIds: ['bot-b'] })

    const initialContext = createBotTurnContext(fs)
    initialContext.setSharedLessons?.(reader)
    const emptyChain: unknown[] = []
    const sessionRecord = {
      sessionId: 'orca_session_id:sess-compact-1',
      provider: 'claude' as const,
      location: { workspaceId: 'folder:folder-bot-b', host: { kind: 'local' as const } },
      providerHandleChain: emptyChain,
      instructionsEachStart: false
    }

    const preamble = await botSessionInstructions(
      initialContext,
      [botRecord],
      sessionRecord,
      tempDir,
      null,
      fs,
      reader
    )
    expect(preamble).toContain(proposed.id)
    const launched = initialContext.launchedInstructions?.(sessionRecord.sessionId)
    expect(launched?.botContextKeys?.sharedLessons).toBeTruthy()

    // Compaction clears home keys, but MUST retain durable unknown shared-lessons evidence.
    const storedRecord = {
      ...agentSessionRecordFixture(),
      instructionsKey: launched?.key,
      openedInstructionsKey: launched?.key,
      botContextKeys: launched?.botContextKeys
    }
    const compacted = withCompactedAgentSessionContext(storedRecord)
    expect(compacted.botContextKeys).toEqual({ sharedLessons: '?' })

    // A delayed pre-compaction turnEnded receipt must NOT write stale memory/soul back onto the sentinel.
    const afterDelayedWrite = recordAgentSessionBotContextKeys(compacted, { memory: 'stale-mem' })
    expect(afterDelayedWrite.botContextKeys).toEqual({ sharedLessons: '?' })

    // Owner withdraws last approved lesson, host restarts, and session resumes with instructionsEachStart=false.
    await lessons.withdraw(proposed.id)
    const restartedContext = createBotTurnContext(fs)
    restartedContext.setSharedLessons?.(reader)
    await botSessionInstructions(
      restartedContext,
      [botRecord],
      {
        ...sessionRecord,
        providerHandleChain: [{ nativeId: 'conv-compact-1' }],
        instructionsKey: compacted.instructionsKey,
        botContextKeys: compacted.botContextKeys
      },
      tempDir,
      null,
      fs,
      reader
    )

    const resumedTurn = await restartedContext.plan(
      sessionRecord.sessionId,
      userMessage('After compaction and restart'),
      undefined,
      'msg-c1'
    )
    expect(resumedTurn?.text).toContain('no approved shared lessons')
    resumedTurn?.given({ instructionsRecorded: true })

    const followUp = await restartedContext.plan(
      sessionRecord.sessionId,
      userMessage('No repeat after clearing'),
      undefined,
      'msg-c2'
    )
    expect(followUp).toBeNull()

    // Control: never-had-lessons session clears botContextKeys to undefined on compaction and stays silent on resume.
    const neverRecord = {
      ...agentSessionRecordFixture(),
      instructionsKey: launched?.key,
      openedInstructionsKey: launched?.key,
      botContextKeys: { soul: 'soul-hash', memory: 'memory-hash' }
    }
    const neverCompacted = withCompactedAgentSessionContext(neverRecord)
    expect(neverCompacted.botContextKeys).toBeUndefined()

    const neverContext = createBotTurnContext(fs)
    neverContext.setSharedLessons?.(reader)
    await botSessionInstructions(
      neverContext,
      [botRecord],
      {
        ...sessionRecord,
        sessionId: 'orca_session_id:sess-compact-never',
        providerHandleChain: [{ nativeId: 'conv-compact-never' }],
        instructionsKey: neverCompacted.instructionsKey,
        botContextKeys: neverCompacted.botContextKeys
      },
      tempDir,
      null,
      fs,
      reader
    )
    const neverTurn = await neverContext.plan(
      'orca_session_id:sess-compact-never',
      userMessage('Never had lessons'),
      undefined,
      'msg-cn1'
    )
    expect(neverTurn?.text ?? '').not.toContain('shared lessons')
  })

  it('preserves retained unknown state across same-host resume after an unrun clearing send', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-lessons-unrun-'))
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
    const fs = {
      readText: async () => null,
      replaceText: async () => true,
      writeText: async () => true
    }
    const botRecord = {
      id: 'bot-b',
      name: 'Beta',
      agent: 'claude' as const,
      folderWorkspaceId: 'folder-bot-b',
      choices: BOT_WORK_CHOICE_DEFAULTS
    }

    const proposed = await lessons.propose({
      title: 'Check edge cases',
      whenToUse: 'Writing reducers',
      body: 'Preserve explicit null values.',
      sourceBotId: 'bot-a'
    })
    await lessons.approve({ lessonId: proposed.id, targetBotIds: ['bot-b'] })

    const turnContext = createBotTurnContext(fs)
    turnContext.setSharedLessons?.(reader)
    const emptyChain: unknown[] = []
    const sessionRecord = {
      sessionId: 'orca_session_id:sess-unrun-1',
      provider: 'claude' as const,
      location: { workspaceId: 'folder:folder-bot-b', host: { kind: 'local' as const } },
      providerHandleChain: emptyChain,
      instructionsEachStart: false
    }

    await botSessionInstructions(turnContext, [botRecord], sessionRecord, tempDir, null, fs, reader)
    const launched = turnContext.launchedInstructions?.(sessionRecord.sessionId)

    // Owner withdraws last lesson; clearing send is admitted, then proved unrun.
    await lessons.withdraw(proposed.id)
    const admittedClear = await turnContext.plan(
      sessionRecord.sessionId,
      userMessage('First clear attempt'),
      undefined,
      'msg-clear-unrun'
    )
    expect(admittedClear?.text).toContain('no approved shared lessons')
    admittedClear?.given({ instructionsRecorded: true })

    const rolledBack = turnContext.unrun?.(sessionRecord.sessionId, 'msg-clear-unrun')
    expect(rolledBack?.keys.sharedLessons).toBe('?')

    // Same-host resume passes live kept entry (with kept.sharedLessons === null) and instructionsEachStart=false.
    await botSessionInstructions(
      turnContext,
      [botRecord],
      {
        ...sessionRecord,
        providerHandleChain: [{ nativeId: 'conv-unrun-1' }],
        instructionsKey: launched?.key,
        botContextKeys: { ...launched?.botContextKeys, ...rolledBack?.keys }
      },
      tempDir,
      null,
      fs,
      reader
    )

    const retryClear = await turnContext.plan(
      sessionRecord.sessionId,
      userMessage('Retry after unrun'),
      undefined,
      'msg-clear-retry'
    )
    expect(retryClear?.text).toContain('no approved shared lessons')
    retryClear?.given({ instructionsRecorded: true })

    const afterRetry = await turnContext.plan(
      sessionRecord.sessionId,
      userMessage('Silent once delivered'),
      undefined,
      'msg-clear-done'
    )
    expect(afterRetry).toBeNull()

    // Control: same-host resume for a session that never had lessons stays silent.
    const quietSession = {
      ...sessionRecord,
      sessionId: 'orca_session_id:sess-unrun-quiet'
    }
    await botSessionInstructions(turnContext, [botRecord], quietSession, tempDir, null, fs, reader)
    const quietLaunched = turnContext.launchedInstructions?.(quietSession.sessionId)
    await botSessionInstructions(
      turnContext,
      [botRecord],
      {
        ...quietSession,
        providerHandleChain: [{ nativeId: 'conv-quiet' }],
        instructionsKey: quietLaunched?.key,
        botContextKeys: quietLaunched?.botContextKeys
      },
      tempDir,
      null,
      fs,
      reader
    )
    const quietTurn = await turnContext.plan(
      quietSession.sessionId,
      userMessage('Still quiet'),
      undefined,
      'msg-quiet-1'
    )
    expect(quietTurn).toBeNull()
  })
})
