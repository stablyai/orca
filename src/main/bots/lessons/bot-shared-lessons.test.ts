import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BOT_SHARED_LESSON_LIMITS } from '#shared/bots/lessons/bot-shared-lesson'
import { BotSharedLessonError } from './bot-shared-lesson-error'
import { BotSharedLessonStore, BotSharedLessons } from './bot-shared-lesson-store'

type TestBot = { id: string; name: string }

function createHarness(initialBots: TestBot[]) {
  const bots = [...initialBots]
  let tempDir = ''
  let changeCount = 0
  let clock = Date.parse('2026-04-01T10:00:00.000Z')
  const nextNow = () => {
    clock += 1_000
    return new Date(clock)
  }

  return {
    bots,
    get changeCount() {
      return changeCount
    },
    async init() {
      tempDir = await mkdtemp(join(tmpdir(), 'orca-shared-lessons-'))
      const filePath = join(tempDir, 'bot-shared-lessons.json')
      const makeService = () =>
        new BotSharedLessons({
          store: new BotSharedLessonStore(() => filePath),
          bots: () => bots,
          changed: () => {
            changeCount += 1
          },
          now: nextNow
        })
      return { filePath, makeService, service: makeService() }
    },
    async cleanup() {
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true })
        tempDir = ''
      }
    }
  }
}

describe('BotSharedLessons canonical store and lifecycle', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('keeps proposed lessons pending and invisible until owner approval, then exposes only to selected target bots', async () => {
    const harness = createHarness([
      { id: 'bot-img-a', name: 'Illustrator A' },
      { id: 'bot-img-b', name: 'Illustrator B' },
      { id: 'bot-docs', name: 'Docs Writer' }
    ])
    cleanups.push(() => harness.cleanup())
    const { service } = await harness.init()

    const proposed = await service.propose({
      title: 'Avoid deformed hands in portraits',
      whenToUse: 'Generating or editing human portraits with visible hands',
      body: 'Specify natural finger counts and relaxed poses instead of complex intertwined gestures.',
      sourceBotId: 'bot-img-a',
      targetBotIds: ['bot-img-b', 'bot-img-b'],
      sourceTask: 'Fix portrait hand artifacts in campaign banner',
      sourceItemId: 42
    })

    expect(proposed.id).toMatch(/^les_[a-f0-9]+$/)
    expect(proposed.status).toBe('pending')
    expect(proposed.targetBotIds).toEqual(['bot-img-b'])
    expect(proposed.provenance).toEqual({
      sourceBotId: 'bot-img-a',
      sourceBotName: 'Illustrator A',
      learnedAt: proposed.createdAt,
      sourceTask: 'Fix portrait hand artifacts in campaign banner',
      sourceItemId: 42
    })

    // Invisible to every bot until owner approves.
    expect(await service.listApprovedForBot('bot-img-a')).toEqual([])
    expect(await service.listApprovedForBot('bot-img-b')).toEqual([])
    expect(await service.getApprovedForBot(proposed.id, 'bot-img-b')).toBeNull()

    // Approving with 0 target bots or an unknown target bot fails closed.
    await expect(service.approve({ lessonId: proposed.id, targetBotIds: [] })).rejects.toThrowError(
      BotSharedLessonError
    )
    await expect(
      service.approve({ lessonId: proposed.id, targetBotIds: ['bot-missing'] })
    ).rejects.toThrowError(BotSharedLessonError)

    // Owner edits and approves atomically for bot-img-a and bot-img-b only.
    const approved = await service.approve({
      lessonId: proposed.id,
      targetBotIds: ['bot-img-b', 'bot-img-a', 'bot-img-b'],
      title: 'Avoid hand artifacts in portrait prompts',
      whenToUse: 'Prompting image models for people with visible hands',
      body: 'Keep hands relaxed and unoccluded; avoid asking for intertwined fingers.'
    })

    expect(approved.status).toBe('approved')
    expect(approved.approvedAt).toBe(approved.updatedAt)
    expect(approved.targetBotIds).toEqual(['bot-img-b', 'bot-img-a'])
    expect(approved.title).toBe('Avoid hand artifacts in portrait prompts')
    expect(approved.provenance).toEqual(proposed.provenance)

    // Assigned bots read the approved lesson; unassigned bot-docs sees nothing.
    expect((await service.listApprovedForBot('bot-img-a')).map((entry) => entry.id)).toEqual([
      approved.id
    ])
    expect((await service.listApprovedForBot('bot-img-b')).map((entry) => entry.id)).toEqual([
      approved.id
    ])
    expect(await service.getApprovedForBot(approved.id, 'bot-img-b')).toEqual(approved)
    expect(await service.listApprovedForBot('bot-docs')).toEqual([])
    expect(await service.getApprovedForBot(approved.id, 'bot-docs')).toBeNull()
  })

  it('applies owner edits and withdrawals immediately to every assigned bot while preserving provenance', async () => {
    const harness = createHarness([
      { id: 'bot-a', name: 'Alpha' },
      { id: 'bot-b', name: 'Beta' },
      { id: 'bot-c', name: 'Gamma' }
    ])
    cleanups.push(() => harness.cleanup())
    const { service } = await harness.init()

    const proposed = await service.propose({
      title: 'Verify migrations before deploy',
      whenToUse: 'Preparing database migrations',
      body: 'Run dry-run migration check first.',
      sourceBotId: 'bot-a',
      sourceTask: 'Staging migration failure'
    })
    const approved = await service.approve({
      lessonId: proposed.id,
      targetBotIds: ['bot-a', 'bot-b']
    })

    const updated = await service.update({
      lessonId: approved.id,
      body: 'Run dry-run migration check and verify rollback script before deploy.',
      targetBotIds: ['bot-b', 'bot-c']
    })

    expect(updated.status).toBe('approved')
    expect(updated.provenance).toEqual(proposed.provenance)
    expect(await service.listApprovedForBot('bot-a')).toEqual([])
    expect((await service.getApprovedForBot(approved.id, 'bot-b'))?.body).toContain(
      'rollback script'
    )
    expect((await service.getApprovedForBot(approved.id, 'bot-c'))?.body).toContain(
      'rollback script'
    )

    // Approved lessons cannot lose all targets via update (must use withdraw).
    await expect(service.update({ lessonId: approved.id, targetBotIds: [] })).rejects.toThrowError(
      BotSharedLessonError
    )

    const withdrawn = await service.withdraw(approved.id)
    expect(withdrawn.status).toBe('withdrawn')
    expect(withdrawn.withdrawnAt).toBe(withdrawn.updatedAt)
    expect(withdrawn.provenance).toEqual(proposed.provenance)

    expect(await service.listApprovedForBot('bot-b')).toEqual([])
    expect(await service.listApprovedForBot('bot-c')).toEqual([])
    expect(await service.getApprovedForBot(approved.id, 'bot-b')).toBeNull()
    expect(await service.getApprovedForBot(approved.id, 'bot-c')).toBeNull()

    // Withdrawn lessons cannot be approved or updated again.
    await expect(
      service.approve({ lessonId: approved.id, targetBotIds: ['bot-b'] })
    ).rejects.toThrowError(BotSharedLessonError)
    await expect(service.update({ lessonId: approved.id, title: 'Retry' })).rejects.toThrowError(
      BotSharedLessonError
    )
  })

  it('declines pending proposals cleanly and tolerates deleted source or sibling target bots on read', async () => {
    const harness = createHarness([
      { id: 'bot-origin', name: 'Origin Bot' },
      { id: 'bot-survivor', name: 'Survivor Bot' },
      { id: 'bot-removed', name: 'Removed Bot' }
    ])
    cleanups.push(() => harness.cleanup())
    const { service, makeService } = await harness.init()

    const toDecline = await service.propose({
      title: 'Too project specific',
      whenToUse: 'Legacy billing script',
      body: 'Hardcoded repo detail.',
      sourceBotId: 'bot-origin'
    })
    const declined = await service.decline(toDecline.id)
    expect(declined.status).toBe('declined')
    expect(declined.declinedAt).toBe(declined.updatedAt)
    await expect(
      service.approve({ lessonId: declined.id, targetBotIds: ['bot-survivor'] })
    ).rejects.toThrowError(BotSharedLessonError)

    const kept = await service.propose({
      title: 'Prefer deterministic timestamps in snapshots',
      whenToUse: 'Writing test fixtures',
      body: 'Freeze wall-clock dates to avoid flaky snapshot diffs.',
      sourceBotId: 'bot-origin'
    })
    await service.approve({
      lessonId: kept.id,
      targetBotIds: ['bot-survivor', 'bot-removed']
    })

    // Rename/delete source bot and delete sibling target bot.
    harness.bots.splice(0, harness.bots.length, { id: 'bot-survivor', name: 'Survivor Bot' })

    const reloaded = makeService()
    const visible = await reloaded.listApprovedForBot('bot-survivor')
    expect(visible).toHaveLength(1)
    expect(visible[0]?.provenance.sourceBotName).toBe('Origin Bot')
    expect(visible[0]?.provenance.sourceBotId).toBe('bot-origin')
  })

  it('serializes concurrent writes without losing updates and rejects blank or oversized inputs', async () => {
    const harness = createHarness([
      { id: 'bot-1', name: 'One' },
      { id: 'bot-2', name: 'Two' }
    ])
    cleanups.push(() => harness.cleanup())
    const { service, makeService } = await harness.init()

    await expect(
      service.propose({
        title: '   ',
        whenToUse: 'Any work',
        body: 'Valid body',
        sourceBotId: 'bot-1'
      })
    ).rejects.toThrowError(BotSharedLessonError)

    await expect(
      service.propose({
        title: 'x'.repeat(BOT_SHARED_LESSON_LIMITS.title + 1),
        whenToUse: 'Any work',
        body: 'Valid body',
        sourceBotId: 'bot-1'
      })
    ).rejects.toThrowError(BotSharedLessonError)

    const batch = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        service.propose({
          title: `Lesson ${index + 1}`,
          whenToUse: `Scenario ${index + 1}`,
          body: `Reusable guidance ${index + 1}`,
          sourceBotId: index % 2 === 0 ? 'bot-1' : 'bot-2'
        })
      )
    )

    expect(new Set(batch.map((lesson) => lesson.id)).size).toBe(12)
    const reloaded = makeService()
    const listed = await reloaded.list()
    expect(listed).toHaveLength(12)
    expect(harness.changeCount).toBe(12)
  })

  it('counts capacity only against active lessons and prunes oldest terminal history within its bound', async () => {
    const harness = createHarness([{ id: 'bot-1', name: 'One' }])
    cleanups.push(() => harness.cleanup())
    const { filePath, makeService } = await harness.init()

    const maxActive = BOT_SHARED_LESSON_LIMITS.maxLessons
    const seededTerminal = Array.from({ length: maxActive }, (_, i) => {
      const iso = new Date(Date.parse('2026-01-01T00:00:00.000Z') + i * 1_000).toISOString()
      const status = i % 2 === 0 ? 'declined' : 'withdrawn'
      return {
        id: `les_term_${String(i).padStart(4, '0')}`,
        title: `Terminal ${i}`,
        body: `Terminal body ${i}`,
        whenToUse: `Terminal when ${i}`,
        status,
        targetBotIds: ['bot-1'],
        provenance: { sourceBotId: 'bot-1', sourceBotName: 'One', learnedAt: iso },
        createdAt: iso,
        updatedAt: iso,
        ...(status === 'declined' ? { declinedAt: iso } : { withdrawnAt: iso })
      }
    })
    await writeFile(filePath, JSON.stringify({ v: 1, lessons: seededTerminal }), 'utf8')

    // 500 terminal lessons with 0 active lessons must NOT block new proposals!
    const service = makeService()
    const fresh = await service.propose({
      title: 'Fresh active lesson',
      whenToUse: 'New task',
      body: 'Reusable guidance.',
      sourceBotId: 'bot-1'
    })
    expect(fresh.status).toBe('pending')

    // Declining the fresh lesson triggers terminal pruning: oldest terminal lesson is dropped, newest kept.
    const declinedFresh = await service.decline(fresh.id)
    const afterPrune = await makeService().list()
    const terminalAfter = afterPrune.filter(
      (entry) => entry.status === 'declined' || entry.status === 'withdrawn'
    )
    expect(terminalAfter).toHaveLength(maxActive)
    expect(terminalAfter.some((entry) => entry.id === declinedFresh.id)).toBe(true)
    expect(terminalAfter.some((entry) => entry.id === 'les_term_0000')).toBe(false)

    // 500 active lessons (pending + approved) MUST still enforce the active capacity cap.
    const seededActive = Array.from({ length: maxActive }, (_, i) => {
      const iso = new Date(Date.parse('2026-02-01T00:00:00.000Z') + i * 1_000).toISOString()
      const status = i % 2 === 0 ? 'pending' : 'approved'
      return {
        id: `les_act_${String(i).padStart(4, '0')}`,
        title: `Active ${i}`,
        body: `Active body ${i}`,
        whenToUse: `Active when ${i}`,
        status,
        targetBotIds: ['bot-1'],
        provenance: { sourceBotId: 'bot-1', sourceBotName: 'One', learnedAt: iso },
        createdAt: iso,
        updatedAt: iso,
        ...(status === 'approved' ? { approvedAt: iso } : {})
      }
    })
    await writeFile(filePath, JSON.stringify({ v: 1, lessons: seededActive }), 'utf8')
    await expect(
      makeService().propose({
        title: 'Over active limit',
        whenToUse: 'Overflow',
        body: 'Should fail.',
        sourceBotId: 'bot-1'
      })
    ).rejects.toThrowError(BotSharedLessonError)
  })
})
