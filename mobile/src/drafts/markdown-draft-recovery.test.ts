import { afterEach, expect, it, vi } from 'vitest'
import {
  discardRecoveredMarkdownDraft,
  loadDocumentEditDraft,
  markdownTabDraftKey,
  saveDocumentEditDraft
} from './document-edit-draft-rows'
import { loadMissingMarkdownDrafts } from './markdown-draft-recovery'
import { resetDurableDraftRowsForTests } from './durable-draft-rows'
import { publishPageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'

afterEach(() => {
  resetDurableDraftRowsForTests()
  publishPageDeviceStore(null)
  vi.useRealTimers()
})

it('finds durably stored edits when the host no longer publishes their Markdown tab', async () => {
  vi.useFakeTimers()
  const rows = new Map<string, string>()
  publishPageDeviceStore({
    available: () => true,
    read: async (_table, keys) => ({
      status: 'ok',
      values: keys.map((key) => rows.get(key) ?? null)
    }),
    write: async (_table, ops) => {
      for (const { key, value } of ops) {
        if (value === null) {
          rows.delete(key)
        } else {
          rows.set(key, value)
        }
      }
      return { written: true }
    }
  })
  const scope = { hostId: 'laptop', worktreeId: 'workspace', executionHost: 'server:paired' }
  const renamed = { tabId: 'old-tab', path: 'notes/checklist.md' }
  const stillOpen = { tabId: 'open-tab', path: 'notes/status.md' }
  const oldKey = markdownTabDraftKey(scope, renamed.tabId)
  const openKey = markdownTabDraftKey(scope, stillOpen.tabId)
  const draft = { content: 'Verify the backup', baseHash: 'release', savedAt: 5 }
  await Promise.all([
    loadDocumentEditDraft(oldKey, { scope, ...renamed }),
    loadDocumentEditDraft(openKey, { scope, ...stillOpen })
  ])
  saveDocumentEditDraft(oldKey, draft)
  saveDocumentEditDraft(openKey, { content: 'Send the report', baseHash: 'status', savedAt: 6 })
  await vi.runAllTimersAsync()

  const latestTabIds = ['renamed-tab', stillOpen.tabId]
  const recovered = await loadMissingMarkdownDrafts(scope, latestTabIds)
  expect(recovered).toEqual([{ ...renamed, ...draft }])
  expect(
    await loadMissingMarkdownDrafts({ ...scope, hostId: 'another-laptop' }, latestTabIds)
  ).toEqual([])
  expect(await loadMissingMarkdownDrafts(scope, [renamed.tabId, stillOpen.tabId])).toEqual([])

  expect(await discardRecoveredMarkdownDraft(scope, { ...renamed, ...draft })).toBe(true)
  expect(await loadMissingMarkdownDrafts(scope, latestTabIds)).toEqual([])
  expect(await loadDocumentEditDraft(openKey)).toEqual({
    content: 'Send the report',
    baseHash: 'status',
    savedAt: 6
  })
})
