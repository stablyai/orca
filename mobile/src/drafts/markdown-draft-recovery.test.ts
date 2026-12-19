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

it('recovers saved edits even when the original tab disappears and a store read fails', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  const day = 24 * 60 * 60 * 1000
  const rows = new Map<string, { value: string; writtenAt: number }>()
  let unavailableKey: string | undefined
  publishPageDeviceStore({
    available: () => true,
    read: async (_table, keys) =>
      unavailableKey !== undefined && keys.includes(unavailableKey)
        ? { status: 'unavailable' }
        : { status: 'ok', values: keys.map((key) => rows.get(key)?.value ?? null) },
    write: async (_table, ops) => {
      for (const { key, value } of ops) {
        if (value === null) {
          rows.delete(key)
        } else {
          rows.set(key, { value, writtenAt: Date.now() })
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
  await vi.runAllTimersAsync()

  vi.setSystemTime(20 * day)
  const refreshed = { ...draft, savedAt: Date.now() }
  saveDocumentEditDraft(oldKey, refreshed)
  await vi.runAllTimersAsync()

  vi.setSystemTime(31 * day)
  for (const [key, row] of rows) {
    if (Date.now() - row.writtenAt > 30 * day) {
      rows.delete(key)
    }
  }

  const latestTabIds = ['renamed-tab', stillOpen.tabId]
  const indexKey = [...rows.keys()].find((key) => key.startsWith('draft:markdownTabIndex:'))
  expect(indexKey).toBeDefined()
  unavailableKey = indexKey
  expect(await loadMissingMarkdownDrafts(scope, latestTabIds)).toBeUndefined()
  unavailableKey = oldKey
  expect(await loadMissingMarkdownDrafts(scope, latestTabIds)).toBeUndefined()
  unavailableKey = undefined

  saveDocumentEditDraft(openKey, { content: 'Send the report', baseHash: 'status', savedAt: 6 })
  await vi.runAllTimersAsync()

  const recovered = await loadMissingMarkdownDrafts(scope, latestTabIds)
  expect(recovered).toEqual([{ ...renamed, ...refreshed }])
  expect(
    await loadMissingMarkdownDrafts({ ...scope, hostId: 'another-laptop' }, latestTabIds)
  ).toEqual([])
  expect(await loadMissingMarkdownDrafts(scope, [renamed.tabId, stillOpen.tabId])).toEqual([])

  expect(await discardRecoveredMarkdownDraft(scope, { ...renamed, ...refreshed })).toBe(true)
  expect(await loadMissingMarkdownDrafts(scope, latestTabIds)).toEqual([])
  expect(await loadDocumentEditDraft(openKey)).toEqual({
    content: 'Send the report',
    baseHash: 'status',
    savedAt: 6
  })
})
