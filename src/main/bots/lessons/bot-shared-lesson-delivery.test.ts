import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BOT_SHARED_LESSON_LIMITS } from '#shared/bots/lessons/bot-shared-lesson'
import { formatBotSharedLessonsCatalog } from '#shared/bots/lessons/bot-shared-lesson-catalog'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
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
})
