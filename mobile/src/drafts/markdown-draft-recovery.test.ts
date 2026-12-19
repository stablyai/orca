import { afterEach, describe, expect, it, vi } from 'vitest'
import { hashMarkdownContent } from '../../../src/shared/editor/markdown/mobile-markdown-document'
import { renameEditorFiles } from '../../../src/shared/workspace-layout/editor-tabs/workspace-layout-editor-rekey'
import { projectSessionTabs } from '../../../src/shared/workspace-layout/old-client/old-client-session-tabs-projection'
import type { WorkspaceLayoutModel } from '../../../src/shared/workspace-layout/workspace-layout-model'
import {
  discardMarkdownTabDraft,
  dropDocumentEditDraft,
  getDocumentEditDraftSnapshot,
  hasActiveDocumentEditDraft,
  holdDocumentEditDraftOffer,
  loadDocumentEditDraft,
  loadOrphanedWorkspaceMarkdownDrafts,
  markdownTabDraftKey,
  resetDocumentEditDraftRowsForTests,
  saveDocumentEditDraft
} from './document-edit-draft-rows'
import { markdownDraftIndexKey } from './markdown-draft-index'
import { publishPageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'

const DAY_MS = 24 * 60 * 60 * 1000

function installStore() {
  const rows = new Map<string, { value: string; writtenAt: number }>()
  const opsLog: string[] = []
  let unavailableKey: string | undefined
  let failWriteKey: string | undefined
  publishPageDeviceStore({
    available: () => true,
    read: async (_table, keys) => {
      opsLog.push(`read:${keys.join(',')}`)
      return unavailableKey !== undefined && keys.includes(unavailableKey)
        ? { status: 'unavailable' }
        : { status: 'ok', values: keys.map((k) => rows.get(k)?.value ?? null) }
    },
    write: async (_table, ops) => {
      for (const { key, value } of ops) {
        opsLog.push(`write:${key}`)
        if (failWriteKey === key) {
          return { written: false, refusal: 'unavailable' }
        }
        if (value === null) {
          rows.delete(key)
        } else {
          rows.set(key, { value, writtenAt: Date.now() })
        }
      }
      return { written: true }
    }
  })
  return {
    rows,
    opsLog,
    setUnavailable: (key: string | undefined) => {
      unavailableKey = key
    },
    setFailWrite: (key: string | undefined) => {
      failWriteKey = key
    },
    expireOlderThan: (ttlMs: number) => {
      for (const [key, row] of rows) {
        if (Date.now() - row.writtenAt > ttlMs) {
          rows.delete(key)
        }
      }
    }
  }
}

function projectMarkdownTab(model: WorkspaceLayoutModel, workspaceKey: string) {
  const projected = projectSessionTabs(
    workspaceKey,
    model.workspaces[workspaceKey],
    { activeGroupIdByWorktree: {}, groups: {}, panes: {}, editorDrafts: {} },
    { tabLabels: {}, terminalRows: {}, browserTabs: {} },
    false
  )
  const row = projected.tabs.find((tab) => tab.type === 'markdown')
  if (!row || row.type !== 'markdown') {
    throw new Error('Expected markdown tab')
  }
  return row
}

afterEach(() => {
  resetDocumentEditDraftRowsForTests()
  publishPageDeviceStore(null)
  vi.useRealTimers()
})

describe('markdown draft recovery across host-side renames', () => {
  it('writes draft before index, recovers after host rename + restart + TTL, and keeps metadata intact on failed discard', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const store = installStore()
    const workspaceKey = 'folder:/repo'
    const oldId = '/repo/notes/checklist.md'
    const newId = '/repo/notes/release-checklist.md'
    const base = '# Checklist\n- Review deployment plan\n'
    const baseHash = hashMarkdownContent(base)
    const initial: WorkspaceLayoutModel = {
      hostId: 'local',
      records: {},
      legacy: { terminalRowOwners: {} },
      workspaces: {
        [workspaceKey]: {
          worktreeId: workspaceKey,
          tabs: [
            {
              id: oldId,
              kind: 'editor',
              entityId: oldId,
              createdAt: 1,
              customTitle: null,
              color: null
            }
          ],
          groups: [{ id: 'g1', tabOrder: [oldId] }],
          editorFiles: [
            { filePath: oldId, relativePath: 'notes/checklist.md', language: 'markdown' }
          ]
        }
      }
    }
    const oldTab = projectMarkdownTab(initial, workspaceKey)
    const scope = { hostId: 'laptop', executionHost: 'server:remote-1', worktreeId: workspaceKey }
    const oldLoc = {
      scope,
      tabId: oldTab.id,
      title: oldTab.title,
      relativePath: oldTab.relativePath,
      filePath: oldTab.filePath
    }
    const openLoc = {
      scope,
      tabId: '/repo/notes/status.md',
      title: 'status.md',
      relativePath: 'notes/status.md',
      filePath: '/repo/notes/status.md'
    }
    const oldKey = markdownTabDraftKey(scope, oldLoc.tabId)
    const openKey = markdownTabDraftKey(scope, openLoc.tabId)
    const indexKey = markdownDraftIndexKey(scope)

    await Promise.all([
      loadDocumentEditDraft(oldKey, oldLoc),
      loadDocumentEditDraft(openKey, openLoc)
    ])
    store.opsLog.length = 0
    saveDocumentEditDraft(oldKey, { content: `${base}- First\n`, baseHash, savedAt: 10 }, oldLoc)
    await vi.runAllTimersAsync()

    // Draft row must be written before any index round trip so hide-flush delivers edits first.
    expect(store.opsLog[0]).toBe(`write:${oldKey}`)

    // Refreshing 20 days later advances index mtime so 30-day TTL eviction keeps both rows.
    vi.setSystemTime(20 * DAY_MS)
    const refreshed = { content: `${base}- Verify backup\n`, baseHash, savedAt: Date.now() }
    saveDocumentEditDraft(oldKey, refreshed, oldLoc)
    saveDocumentEditDraft(
      openKey,
      { content: 'Status note', baseHash: 'h-status', savedAt: Date.now() },
      openLoc
    )
    await vi.runAllTimersAsync()

    vi.setSystemTime(31 * DAY_MS)
    store.expireOlderThan(30 * DAY_MS)
    expect(store.rows.has(indexKey)).toBe(true)
    expect(store.rows.has(oldKey)).toBe(true)

    // Simulate app restart + host-side rename.
    resetDocumentEditDraftRowsForTests()
    const renamed = renameEditorFiles(initial, {
      type: 'renameEditorFiles',
      workspace: workspaceKey,
      renames: [
        {
          fileId: oldId,
          newFileId: newId,
          record: {
            fromFilePath: oldId,
            file: {
              filePath: newId,
              relativePath: 'notes/release-checklist.md',
              language: 'markdown'
            }
          }
        }
      ]
    })
    expect(renamed.ok).toBe(true)
    if (!renamed.ok) {
      throw new Error('Expected rename to succeed')
    }
    const newTab = projectMarkdownTab(renamed.model, workspaceKey)
    const openTabIds = [newTab.id, openLoc.tabId]

    store.setUnavailable(indexKey)
    expect(await loadOrphanedWorkspaceMarkdownDrafts(scope, openTabIds)).toBeUndefined()
    store.setUnavailable(oldKey)
    expect(await loadOrphanedWorkspaceMarkdownDrafts(scope, openTabIds)).toBeUndefined()
    store.setUnavailable(undefined)

    // Host and execution-host isolation.
    expect(
      await loadOrphanedWorkspaceMarkdownDrafts({ ...scope, hostId: 'other' }, openTabIds)
    ).toEqual([])
    expect(
      await loadOrphanedWorkspaceMarkdownDrafts({ ...scope, executionHost: undefined }, openTabIds)
    ).toEqual([])

    const recovered = await loadOrphanedWorkspaceMarkdownDrafts(scope, openTabIds)
    expect(recovered).toHaveLength(1)
    expect(recovered?.[0]).toMatchObject({ tabId: oldId, title: 'checklist.md', ...refreshed })

    // Failed discard without an active slot must keep the draft + index metadata and not leak a slot.
    store.setFailWrite(oldKey)
    expect(await discardMarkdownTabDraft(scope, oldId, refreshed)).toBe(false)
    expect(hasActiveDocumentEditDraft(oldKey)).toBe(false)
    // Failed discard on an active live slot must restore in-memory draft state instead of dropping it.
    await loadDocumentEditDraft(oldKey, oldLoc)
    holdDocumentEditDraftOffer(oldKey, true)
    expect(await discardMarkdownTabDraft(scope, oldId, refreshed)).toBe(false)
    expect(hasActiveDocumentEditDraft(oldKey)).toBe(true)
    expect(getDocumentEditDraftSnapshot(oldKey)).toMatchObject(refreshed)
    store.setFailWrite(undefined)
    resetDocumentEditDraftRowsForTests()
    expect(await loadOrphanedWorkspaceMarkdownDrafts(scope, openTabIds)).toMatchObject([
      { tabId: oldId, title: 'checklist.md', relativePath: 'notes/checklist.md' }
    ])

    // Discard refuses stale version mismatches and cleans up storage + index when matching, keeping open drafts.
    expect(await discardMarkdownTabDraft(scope, oldId, { ...refreshed, savedAt: 1 })).toBe(false)
    expect(await discardMarkdownTabDraft(scope, oldId, refreshed)).toBe(true)
    expect(await loadOrphanedWorkspaceMarkdownDrafts(scope, openTabIds)).toEqual([])
    expect(await loadDocumentEditDraft(openKey, openLoc)).toMatchObject({ content: 'Status note' })

    // Dropping the last remaining open draft removes the workspace index row.
    dropDocumentEditDraft(openKey, openLoc)
    await vi.runAllTimersAsync()
    expect(store.rows.has(indexKey)).toBe(false)
  })
})
