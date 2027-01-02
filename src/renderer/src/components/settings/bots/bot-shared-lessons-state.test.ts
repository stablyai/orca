import { describe, expect, it } from 'vitest'
import type { BotSharedLesson } from '#shared/bots/lessons/bot-shared-lesson'
import {
  addBusyLessonId,
  applyLessonEditorChange,
  canSaveLessonDraft,
  clearEditingLessonId,
  createLatestRequestGuard,
  createLessonDraft,
  partitionSharedLessons,
  removeBusyLessonId,
  resolveBotCatalogLoadStatus,
  resolveSharedLessonEditorState,
  shouldShowSharedLessonsInitialLoading,
  toggleLessonTargetBot,
  upsertSharedLesson
} from './bot-shared-lessons-state'

function lesson(overrides: Partial<BotSharedLesson> = {}): BotSharedLesson {
  return {
    id: 'les_a',
    title: 'Check hands in portraits',
    whenToUse: 'Generating images of people',
    body: 'Describe relaxed hand poses.',
    status: 'pending',
    targetBotIds: ['bot-1', 'bot-deleted'],
    provenance: {
      sourceBotId: 'bot-1',
      sourceBotName: 'Alpha',
      learnedAt: '2026-04-01T10:00:00.000Z',
      sourceTask: 'Banner refresh'
    },
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T10:00:00.000Z',
    ...overrides
  }
}

describe('bot-shared-lessons UI state helpers', () => {
  it('initializes drafts with only existing bot IDs, toggles selections, and validates required fields', () => {
    const validBotIds = new Set(['bot-1', 'bot-2'])
    const draft = createLessonDraft(lesson(), validBotIds)
    expect(draft.targetBotIds).toEqual(['bot-1'])
    expect(canSaveLessonDraft(draft, true)).toBe(true)

    const added = toggleLessonTargetBot(draft, 'bot-2')
    expect(added.targetBotIds).toEqual(['bot-1', 'bot-2'])

    const removed1 = toggleLessonTargetBot(added, 'bot-1')
    const removedAll = toggleLessonTargetBot(removed1, 'bot-2')
    expect(removedAll.targetBotIds).toEqual([])
    expect(canSaveLessonDraft(removedAll, true)).toBe(false)
    expect(canSaveLessonDraft(removedAll, false)).toBe(true)

    expect(canSaveLessonDraft({ ...draft, title: '   ' }, true)).toBe(false)
    expect(canSaveLessonDraft({ ...draft, whenToUse: '' }, true)).toBe(false)
    expect(canSaveLessonDraft({ ...draft, body: ' \n ' }, true)).toBe(false)
  })

  it('preserves proposed targets until bots finish loading and prunes deleted bots without losing dirty text edits', () => {
    const item = lesson({ targetBotIds: ['bot-1', 'bot-2'] })

    // Bots catalog not loaded yet -> proposed targets stay untouched instead of being stripped!
    const beforeLoad = resolveSharedLessonEditorState(item, null, null)
    expect(beforeLoad.draft.targetBotIds).toEqual(['bot-1', 'bot-2'])

    // Bots catalog loads with bot-1 and bot-2 -> proposed targets remain selected.
    const loadedBots = new Set(['bot-1', 'bot-2'])
    const afterLoad = resolveSharedLessonEditorState(item, null, loadedBots)
    expect(afterLoad.draft.targetBotIds).toEqual(['bot-1', 'bot-2'])

    // User edits title, whenToUse, and body, then bot-2 is deleted while editor is open.
    const edited = applyLessonEditorChange(item, null, loadedBots, (draft) => ({
      ...draft,
      title: 'Edited title',
      whenToUse: 'Edited trigger',
      body: 'Edited body'
    }))
    const afterBotDeleted = resolveSharedLessonEditorState(item, edited, new Set(['bot-1']))
    expect(afterBotDeleted.draft).toEqual({
      title: 'Edited title',
      whenToUse: 'Edited trigger',
      body: 'Edited body',
      targetBotIds: ['bot-1']
    })
  })

  it('syncs clean drafts to incoming revisions and flags conflict while preserving dirty drafts until reloaded', () => {
    const validBots = new Set(['bot-1', 'bot-2'])
    const v1 = lesson({
      title: 'Original title',
      body: 'Original body',
      targetBotIds: ['bot-1'],
      updatedAt: '2026-04-01T10:00:00.000Z'
    })
    const v2 = lesson({
      title: 'Updated via CLI',
      body: 'New CLI body',
      targetBotIds: ['bot-1', 'bot-2'],
      updatedAt: '2026-04-01T10:05:00.000Z'
    })

    // Clean editor tracks incoming v2 seamlessly without conflict.
    const cleanSynced = resolveSharedLessonEditorState(v2, null, validBots)
    expect(cleanSynced.draft.title).toBe('Updated via CLI')
    expect(cleanSynced.draft.targetBotIds).toEqual(['bot-1', 'bot-2'])
    expect(cleanSynced.hasRevisionConflict).toBe(false)
    expect(cleanSynced.isDirty).toBe(false)

    // Dirty editor preserves unsaved edits and raises revision conflict when v2 arrives.
    const dirtyEdit = applyLessonEditorChange(v1, null, validBots, (draft) => ({
      ...draft,
      title: 'Local desktop edit'
    }))
    const conflicted = resolveSharedLessonEditorState(v2, dirtyEdit, validBots)
    expect(conflicted.draft.title).toBe('Local desktop edit')
    expect(conflicted.hasRevisionConflict).toBe(true)
    expect(conflicted.isDirty).toBe(true)

    // Reloading latest (clearing user edit) adopts v2 and clears conflict.
    const reloaded = resolveSharedLessonEditorState(v2, null, validBots)
    expect(reloaded.draft.title).toBe('Updated via CLI')
    expect(reloaded.hasRevisionConflict).toBe(false)
  })

  it('keeps editors mounted during retries/refreshes after initial load, scopes editingId clearing, and tracks per-lesson busyIds independently', () => {
    // Initial loading placeholder shows ONLY before first load completes.
    expect(shouldShowSharedLessonsInitialLoading(true, false)).toBe(true)
    expect(shouldShowSharedLessonsInitialLoading(false, true)).toBe(false)
    expect(shouldShowSharedLessonsInitialLoading(true, true)).toBe(false)

    // Scoped editingId clear preserves another open editor.
    expect(clearEditingLessonId('les_b', 'les_a')).toBe('les_b')
    expect(clearEditingLessonId('les_a', 'les_a')).toBeNull()
    expect(clearEditingLessonId(null, 'les_a')).toBeNull()

    // Concurrent per-lesson busy tracking.
    const empty: ReadonlySet<string> = new Set()
    const withA = addBusyLessonId(empty, 'les_a')
    const withAB = addBusyLessonId(withA, 'les_b')
    expect(withAB.has('les_a')).toBe(true)
    expect(withAB.has('les_b')).toBe(true)

    const afterB = removeBusyLessonId(withAB, 'les_b')
    expect(afterB.has('les_a')).toBe(true)
    expect(afterB.has('les_b')).toBe(false)

    const afterA = removeBusyLessonId(afterB, 'les_a')
    expect(afterA.size).toBe(0)
  })

  it('distinguishes a failed bot catalog listing from loading and preserves unsaved draft fields across manual bot-catalog retry', () => {
    expect(resolveBotCatalogLoadStatus(false, false, false)).toBe('loading')
    expect(resolveBotCatalogLoadStatus(false, true, false)).toBe('error')
    expect(resolveBotCatalogLoadStatus(false, true, true)).toBe('loading')
    expect(resolveBotCatalogLoadStatus(true, false, false)).toBe('loaded')
    expect(resolveBotCatalogLoadStatus(true, true, false)).toBe('loaded')

    const item = lesson({ targetBotIds: ['bot-1', 'bot-deleted'] })
    const failedStatus = resolveBotCatalogLoadStatus(false, true, false)
    expect(failedStatus).toBe('error')

    // User edits draft while bot catalog listing is in error state (validBotIds is null).
    const draftDuringError = applyLessonEditorChange(item, null, null, (draft) => ({
      ...draft,
      title: 'Draft edited while bots failed to load',
      body: 'Unsaved lesson content.'
    }))
    const stateWhileFailed = resolveSharedLessonEditorState(item, draftDuringError, null)
    expect(stateWhileFailed.draft.title).toBe('Draft edited while bots failed to load')
    expect(stateWhileFailed.draft.targetBotIds).toEqual(['bot-1', 'bot-deleted'])

    // Manual retry succeeds -> bots load, draft text stays intact, valid target preserved, deleted pruned.
    const stateAfterRetry = resolveSharedLessonEditorState(
      item,
      draftDuringError,
      new Set(['bot-1', 'bot-2'])
    )
    expect(stateAfterRetry.draft).toEqual({
      title: 'Draft edited while bots failed to load',
      whenToUse: item.whenToUse,
      body: 'Unsaved lesson content.',
      targetBotIds: ['bot-1']
    })
    expect(canSaveLessonDraft(stateAfterRetry.draft, true)).toBe(true)
  })

  it('partitions pending and approved lessons cleanly and applies live upserts', () => {
    const pendingOlder = lesson({
      id: 'les_1',
      status: 'pending',
      updatedAt: '2026-04-01T08:00:00.000Z'
    })
    const pendingNewer = lesson({
      id: 'les_2',
      status: 'pending',
      updatedAt: '2026-04-01T12:00:00.000Z'
    })
    const approved = lesson({
      id: 'les_3',
      status: 'approved',
      updatedAt: '2026-04-01T09:00:00.000Z'
    })
    const withdrawn = lesson({
      id: 'les_4',
      status: 'withdrawn',
      updatedAt: '2026-04-01T11:00:00.000Z'
    })

    const grouped = partitionSharedLessons([pendingOlder, approved, pendingNewer, withdrawn])
    expect(grouped.pending.map((entry) => entry.id)).toEqual(['les_2', 'les_1'])
    expect(grouped.approved.map((entry) => entry.id)).toEqual(['les_3'])

    const afterApprove = upsertSharedLesson([pendingOlder, approved], {
      ...pendingOlder,
      status: 'approved',
      updatedAt: '2026-04-02T00:00:00.000Z'
    })
    expect(partitionSharedLessons(afterApprove).pending).toEqual([])
    expect(partitionSharedLessons(afterApprove).approved.map((entry) => entry.id)).toEqual([
      'les_1',
      'les_3'
    ])

    const afterWithdraw = upsertSharedLesson(afterApprove, {
      ...approved,
      status: 'withdrawn',
      updatedAt: '2026-04-03T00:00:00.000Z'
    })
    expect(partitionSharedLessons(afterWithdraw).approved.map((entry) => entry.id)).toEqual([
      'les_1'
    ])
  })

  it('cancels stale async loads and invalidates all pending requests on dispose', () => {
    const guard = createLatestRequestGuard()
    const first = guard.next()
    expect(guard.isCurrent(first)).toBe(true)

    const second = guard.next()
    expect(guard.isCurrent(first)).toBe(false)
    expect(guard.isCurrent(second)).toBe(true)

    guard.dispose()
    expect(guard.isCurrent(second)).toBe(false)
  })
})
