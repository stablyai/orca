import type { OrphanedMarkdownDraftsScope } from '../files/session-documents/orphaned-markdown-drafts-scope'
import { createElement, useState } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hashMarkdownContent } from '#shared/editor/markdown/mobile-markdown-document'
import { renameEditorFiles } from '#shared/workspace-layout/editor-tabs/workspace-layout-editor-rekey'
import { projectSessionTabs } from '#shared/workspace-layout/old-client/old-client-session-tabs-projection'
import type { WorkspaceLayoutModel } from '#shared/workspace-layout/workspace-layout-model'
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
import { useDocumentEditDraft } from './use-document-edit-draft'
import {
  matchOrphanedMarkdownDraftByBaseHash,
  orphanedMarkdownDraftTabs
} from '../files/session-documents/orphaned-markdown-draft-tabs'
import { useOrphanedMarkdownDrafts } from '../files/session-documents/use-orphaned-markdown-drafts'
import {
  publishComputerDeviceStores,
  publishPageDeviceStore
} from '../mobile-web-shell/bridge/page-storage/page-device-store'
import type { MobileSessionTab } from '../session/tabs/mobile-session-tabs'

const DAY_MS = 24 * 60 * 60 * 1000

function installStore() {
  const rows = new Map<string, { value: string; writtenAt: number }>()
  const opsLog: string[] = []
  let unavailableKey: string | undefined
  let failWriteKey: string | undefined
  let gateReadKey: string | undefined
  let releaseGate: (() => void) | undefined
  // Rows are named as the page names them, by their computer first.
  publishComputerDeviceStores((hostId) => ({
    available: () => true,
    read: async (_table, storeKeys) => {
      const keys = storeKeys.map((key) => (hostId ? `${hostId}\0${key}` : key))
      opsLog.push(`read:${keys.join(',')}`)
      if (gateReadKey !== undefined && keys.includes(gateReadKey)) {
        await new Promise<void>((resolve) => {
          releaseGate = resolve
        })
      }
      return unavailableKey !== undefined && keys.includes(unavailableKey)
        ? { status: 'unavailable' }
        : { status: 'ok', values: keys.map((k) => rows.get(k)?.value ?? null) }
    },
    write: async (_table, ops) => {
      for (const { key: storeKey, value } of ops) {
        const key = hostId ? `${hostId}\0${storeKey}` : storeKey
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
  }))
  return {
    rows,
    opsLog,
    setUnavailable: (key: string | undefined) => {
      unavailableKey = key
    },
    setFailWrite: (key: string | undefined) => {
      failWriteKey = key
    },
    gateRead: (key: string | undefined) => {
      gateReadKey = key
    },
    releaseRead: () => {
      gateReadKey = undefined
      releaseGate?.()
      releaseGate = undefined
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

it('keeps new typing over a restore offer, and the offer once that typing is undone or dropped', async () => {
  vi.useFakeTimers()
  installStore()
  const draftKey = 'document-restore-newer-edits'
  const base = '# Notes\n'
  await loadDocumentEditDraft(draftKey)
  saveDocumentEditDraft(draftKey, {
    content: '# Old draft\n',
    baseHash: hashMarkdownContent(base),
    savedAt: 1
  })
  await vi.runAllTimersAsync()
  resetDocumentEditDraftRowsForTests()

  let typeText!: (content: string) => void
  let restore!: () => void
  function DocumentEditor() {
    const [live, setLive] = useState(base)
    typeText = setLive
    restore = useDocumentEditDraft({
      draftKey,
      base,
      editable: true,
      live,
      onRestore: setLive
    }).restore
    return null
  }

  let renderer!: ReturnType<typeof create>
  await act(async () => {
    renderer = create(createElement(DocumentEditor))
  })
  try {
    await act(async () => typeText('# Notes\nx'))
    await vi.runAllTimersAsync()
    await act(async () => typeText(base))
    await vi.runAllTimersAsync()
    expect(getDocumentEditDraftSnapshot(draftKey)).toMatchObject({ content: '# Old draft\n' })

    await act(async () => typeText('# New typing\n'))
    dropDocumentEditDraft(draftKey)
    expect(getDocumentEditDraftSnapshot(draftKey)).toMatchObject({ content: '# Old draft\n' })
    await act(async () => typeText('# New typing, again\n'))
    await act(async () => restore())
    await vi.runAllTimersAsync()
  } finally {
    await act(async () => renderer.unmount())
  }

  resetDocumentEditDraftRowsForTests()
  expect(await loadDocumentEditDraft(draftKey)).toMatchObject({
    content: '# New typing, again\n'
  })
})

it('keeps the older draft behind newer typing across restarts, until each one is discarded', async () => {
  vi.useFakeTimers()
  const store = installStore()
  const scope = { hostId: 'laptop', worktreeId: 'wt-older' }
  const tabId = '/repo/notes.md'
  const draftKey = markdownTabDraftKey(scope, tabId)
  const markdown = { scope, tabId, title: '', relativePath: 'notes.md', filePath: tabId }
  const base = '# Notes\n'
  const old = { content: '# Old draft\n', baseHash: hashMarkdownContent(base), savedAt: 1 }

  let live = base
  let typeText!: (content: string) => void
  let editDraft!: ReturnType<typeof useDocumentEditDraft>
  function DocumentEditor({ editable = true }: { editable?: boolean }) {
    const [text, setText] = useState(base)
    live = text
    typeText = setText
    editDraft = useDocumentEditDraft({
      draftKey,
      markdown,
      base,
      editable,
      live: text,
      onRestore: setText
    })
    return null
  }
  let renderer: ReturnType<typeof create> | null = null
  const close = async () => {
    await act(async () => renderer?.unmount())
    renderer = null
    await vi.runAllTimersAsync()
  }
  const reopen = async (restarted: boolean) => {
    await close()
    if (restarted) {
      resetDocumentEditDraftRowsForTests()
    }
    await act(async () => {
      renderer = create(createElement(DocumentEditor))
    })
  }

  await loadDocumentEditDraft(draftKey, markdown)
  saveDocumentEditDraft(draftKey, old, markdown)
  await vi.runAllTimersAsync()
  try {
    for (const restarted of [true, false]) {
      await reopen(true)
      expect(editDraft.offer).toMatchObject(old)
      await act(async () => typeText('# Notes\nx'))
      await vi.runAllTimersAsync()
      await reopen(restarted)
      expect(editDraft.offer).toMatchObject({ content: '# Notes\nx' })
      await act(async () => editDraft.discardOffer())
      expect(editDraft.offer).toMatchObject(old)
    }

    // The host closes the tab after typing, before the device returns the older draft.
    store.gateRead(draftKey)
    await reopen(true)
    await act(async () => typeText('# Notes\ny'))
    await act(async () => renderer?.update(createElement(DocumentEditor, { editable: false })))
    await act(async () => store.releaseRead())
    await reopen(true)
    await act(async () => editDraft.restore())
    expect(live).toBe('# Notes\ny')
    await close()

    // The tab is gone from the host: discarding its newest draft leaves the older one to discard next.
    resetDocumentEditDraftRowsForTests()
    const [newest] = (await loadOrphanedWorkspaceMarkdownDrafts(scope, [])) ?? []
    expect(newest).toMatchObject({ content: '# Notes\ny' })
    store.setFailWrite(draftKey)
    expect(await discardMarkdownTabDraft(scope, tabId, newest)).toBe(false)
    expect(getDocumentEditDraftSnapshot(draftKey)).toMatchObject({
      content: '# Notes\ny',
      older: old
    })
    store.setFailWrite(undefined)
    // An app kill right after the confirmed discard must not bring the discarded text back.
    expect(await discardMarkdownTabDraft(scope, tabId, newest)).toBe(true)
    resetDocumentEditDraftRowsForTests()
    // Discarding fresh typing before the first read must leave the unseen draft on disk.
    expect(await discardMarkdownTabDraft(scope, tabId, undefined, '# Notes\nz')).toBe(true)
    resetDocumentEditDraftRowsForTests()
    expect(await loadOrphanedWorkspaceMarkdownDrafts(scope, [])).toMatchObject([old])
    expect(await discardMarkdownTabDraft(scope, tabId, old)).toBe(true)
    expect(store.rows.size).toBe(0)
  } finally {
    await close()
  }
})

it('stores the draft that fits alone when both do not fit together', async () => {
  vi.useFakeTimers()
  const store = installStore()
  const scope = { hostId: 'laptop', worktreeId: 'wt-cap' }
  const markdown = { scope, tabId: 'a.md', title: '', relativePath: 'a.md', filePath: 'a.md' }
  const draftKey = markdownTabDraftKey(scope, markdown.tabId)
  let seed = 1
  const incompressible = Array.from({ length: 600_000 }, () => {
    seed = (seed * 48271) % 2147483647
    return String.fromCharCode(33 + (seed % 90))
  }).join('')
  await loadDocumentEditDraft(draftKey, markdown)
  saveDocumentEditDraft(
    draftKey,
    {
      content: 'new',
      baseHash: 'h',
      savedAt: 2,
      older: { content: incompressible, baseHash: 'h', savedAt: 1 }
    },
    markdown
  )
  await vi.runAllTimersAsync()
  resetDocumentEditDraftRowsForTests()
  expect(await loadDocumentEditDraft(draftKey, markdown)).toEqual({
    content: 'new',
    baseHash: 'h',
    savedAt: 2
  })
  expect(store.rows.has(markdownDraftIndexKey(scope))).toBe(true)

  const older = { content: 'old', baseHash: 'h', savedAt: 1 }
  saveDocumentEditDraft(
    draftKey,
    { content: incompressible, baseHash: 'h', savedAt: 3, older },
    markdown
  )
  await vi.runAllTimersAsync()
  resetDocumentEditDraftRowsForTests()
  expect(await loadDocumentEditDraft(draftKey, markdown)).toEqual(older)
  expect(store.rows.has(markdownDraftIndexKey(scope))).toBe(true)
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
    expect(matchOrphanedMarkdownDraftByBaseHash(base, recovered ?? [])?.tabId).toBe(oldId)
    expect(
      matchOrphanedMarkdownDraftByBaseHash('# Edited on desktop\n', recovered ?? [])
    ).toBeNull()
    expect(matchOrphanedMarkdownDraftByBaseHash('', recovered ?? [])).toBeNull()

    // Failed discard without an active slot must keep the draft + index metadata and not leak a slot.
    store.setFailWrite(oldKey)
    expect(await discardMarkdownTabDraft(scope, oldId, refreshed)).toBe(false)
    expect(hasActiveDocumentEditDraft(oldKey)).toBe(false)
    // Failed discard on an active live slot must restore in-memory draft state instead of dropping it.
    await loadDocumentEditDraft(oldKey, oldLoc)
    holdDocumentEditDraftOffer(oldKey, getDocumentEditDraftSnapshot(oldKey))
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
  })

  it('keeps offered live tabs across rename, drops stale index entries without re-reading, and never resurrects closed tabs', async () => {
    vi.useFakeTimers()
    const store = installStore()
    const scope = { hostId: 'win-box', executionHost: undefined, worktreeId: 'wt-live' }
    const oldTab: MobileSessionTab = {
      type: 'markdown',
      id: 'C:\\repo\\docs\\checklist.md',
      title: 'checklist.md',
      filePath: 'C:\\repo\\docs\\checklist.md',
      relativePath: 'docs\\checklist.md',
      isDirty: false,
      isActive: true,
      documentVersion: 'v1'
    }
    const newTab: MobileSessionTab = {
      ...oldTab,
      id: 'C:\\repo\\docs\\release.md',
      title: 'release.md'
    }
    const liveTab: MobileSessionTab = {
      type: 'terminal',
      id: 'term-1',
      title: 'Shell',
      isActive: false,
      terminal: 'h1'
    }
    const oldKey = markdownTabDraftKey(scope, oldTab.id)
    const staleId = 'C:\\repo\\docs\\expired.md'
    const staleKey = markdownTabDraftKey(scope, staleId)
    const loc = {
      scope,
      tabId: oldTab.id,
      title: '',
      relativePath: oldTab.relativePath,
      filePath: oldTab.filePath
    }
    const staleLoc = {
      scope,
      tabId: staleId,
      title: 'expired.md',
      relativePath: 'docs\\expired.md',
      filePath: staleId
    }

    await Promise.all([
      loadDocumentEditDraft(oldKey, loc),
      loadDocumentEditDraft(staleKey, staleLoc)
    ])
    saveDocumentEditDraft(
      oldKey,
      { content: '# Checklist\n- phone edit', baseHash: 'h1', savedAt: 50 },
      loc
    )
    saveDocumentEditDraft(staleKey, { content: 'stale', baseHash: 'h2', savedAt: 40 }, staleLoc)
    holdDocumentEditDraftOffer(oldKey, getDocumentEditDraftSnapshot(oldKey))
    await vi.runAllTimersAsync()

    // Live offered tab stays orphaned even when doc.isDirty is false; Windows basename fallback works.
    const cleanDocs = new Map([
      [
        oldTab.id,
        {
          status: 'ready' as const,
          content: '# Checklist',
          localContent: '# Checklist',
          baseVersion: 'v1',
          isDirty: false,
          editable: true
        }
      ]
    ])
    expect(
      orphanedMarkdownDraftTabs([newTab], [oldTab], cleanDocs, oldTab.id, {
        hasActiveDraft: (id) => hasActiveDocumentEditDraft(markdownTabDraftKey(scope, id))
      }).map((t) => t.id)
    ).toEqual([oldTab.id])
    expect(
      orphanedMarkdownDraftTabs([], [], new Map(), null, { persistedDrafts: [loc] })[0]?.title
    ).toBe('checklist.md')

    // Simulate restart where staleId's draft row disappeared while its index entry remained.
    store.rows.delete(staleKey)
    resetDocumentEditDraftRowsForTests()

    let sessionTabs: MobileSessionTab[] = [newTab, liveTab]
    const sessionTabsRef = { current: sessionTabs }
    const activeSessionTabIdRef: { current: string | null } = { current: newTab.id }
    const selectedSessionTabIdRef: { current: string | null } = { current: newTab.id }
    const hookScope: OrphanedMarkdownDraftsScope = {
      route: { hostId: scope.hostId, worktreeId: scope.worktreeId },
      tabState: {
        sessionTabsRef,
        setSessionTabs: (updater) => {
          sessionTabs = typeof updater === 'function' ? updater(sessionTabs) : updater
          sessionTabsRef.current = sessionTabs
        },
        activeSessionTabIdRef,
        selectedSessionTabIdRef,
        setActiveSessionTabId: (updater) => {
          activeSessionTabIdRef.current =
            typeof updater === 'function' ? updater(activeSessionTabIdRef.current) : updater
        },
        appliedSessionTabsRevisionRef: { current: 0 }
      },
      documents: { markdownDocsRef: { current: new Map() }, setMarkdownDocs: vi.fn() },
      selection: {
        activeSessionTabTypeRef: { current: 'markdown' },
        switchSessionTabRef: { current: null }
      }
    }

    let hook!: ReturnType<typeof useOrphanedMarkdownDrafts>
    function Harness() {
      hook = useOrphanedMarkdownDrafts(hookScope)
      return null
    }

    // Mount with discovery in flight, apply first snapshot, close liveTab locally, then let discovery settle — must NOT resurrect liveTab.
    store.gateRead(markdownDraftIndexKey(scope))
    let renderer!: ReturnType<typeof create>
    await act(async () => {
      renderer = create(createElement(Harness))
    })
    await act(async () => {
      hookScope.tabState.appliedSessionTabsRevisionRef.current = 1
      hook.mergeOrphanedMarkdownTabs([newTab, liveTab], [newTab, liveTab])
      sessionTabs = [newTab]
      sessionTabsRef.current = sessionTabs
      store.releaseRead()
      await vi.runAllTimersAsync()
    })

    expect(sessionTabs.map((t) => t.id)).toEqual([oldTab.id, newTab.id])

    // Subsequent snapshots must NOT re-read the pruned staleId draft row.
    store.opsLog.length = 0
    await act(async () => {
      hook.mergeOrphanedMarkdownTabs([newTab], sessionTabs)
      await vi.runAllTimersAsync()
    })
    expect(store.opsLog.filter((op) => op.includes(staleKey))).toEqual([])

    // Cleanup on drop removes the workspace index row.
    await act(async () => {
      expect(await hook.discardOrphanedMarkdownDraft(oldTab.id)).toBe(true)
    })
    expect(sessionTabs.map((t) => t.id)).toEqual([newTab.id])
    expect(store.rows.has(markdownDraftIndexKey(scope))).toBe(false)

    // Multiple newly-disappeared drafts load in one batched read, and store outage respects backoff across snapshots.
    const batchA = 'C:\\repo\\docs\\a.md'
    const batchB = 'C:\\repo\\docs\\b.md'
    const keyA = markdownTabDraftKey(scope, batchA)
    const keyB = markdownTabDraftKey(scope, batchB)
    const locA = {
      scope,
      tabId: batchA,
      title: 'a.md',
      relativePath: 'docs\\a.md',
      filePath: batchA
    }
    const locB = {
      scope,
      tabId: batchB,
      title: 'b.md',
      relativePath: 'docs\\b.md',
      filePath: batchB
    }
    await Promise.all([loadDocumentEditDraft(keyA, locA), loadDocumentEditDraft(keyB, locB)])
    const olderA = { content: 'A, older', baseHash: 'ha', savedAt: 7 }
    saveDocumentEditDraft(keyA, { content: 'A', baseHash: 'ha', savedAt: 70, older: olderA }, locA)
    saveDocumentEditDraft(keyB, { content: 'B', baseHash: 'hb', savedAt: 71 }, locB)
    await vi.runAllTimersAsync()
    await act(async () => {
      renderer.unmount()
    })
    resetDocumentEditDraftRowsForTests()
    store.setUnavailable(keyA)
    store.opsLog.length = 0
    await act(async () => {
      renderer = create(createElement(Harness))
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      hookScope.tabState.appliedSessionTabsRevisionRef.current += 1
      hook.mergeOrphanedMarkdownTabs([newTab], [newTab])
      await Promise.resolve()
    })
    // Both keys batched into one read; the snapshot during backoff must not trigger another read.
    expect(store.opsLog.filter((op) => op.startsWith('read:') && op.includes(keyA))).toHaveLength(1)
    expect(store.opsLog.find((op) => op.includes(keyA))).toContain(keyB)
    store.setUnavailable(undefined)
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    expect(sessionTabs.map((t) => t.id)).toEqual([batchB, batchA, newTab.id])
    // Discarding a draft with an older one behind it keeps the tab for that one.
    await act(async () => {
      expect(await hook.discardOrphanedMarkdownDraft(batchA)).toBe(true)
    })
    expect(sessionTabs.map((t) => t.id)).toEqual([batchB, batchA, newTab.id])
    expect(hook.persistedOrphanedDrafts.find((d) => d.tabId === batchA)).toMatchObject(olderA)
    await act(async () => {
      expect(await hook.discardOrphanedMarkdownDraft(batchA)).toBe(true)
      expect(await hook.discardOrphanedMarkdownDraft(batchB)).toBe(true)
    })

    // Drop on an open tab also clears the index row.
    await loadDocumentEditDraft(oldKey, loc)
    saveDocumentEditDraft(oldKey, { content: 'temp', baseHash: 'h3', savedAt: 60 }, loc)
    await vi.runAllTimersAsync()
    dropDocumentEditDraft(oldKey, loc)
    await vi.runAllTimersAsync()
    expect(store.rows.has(markdownDraftIndexKey(scope))).toBe(false)
    await act(async () => {
      renderer.unmount()
    })
  })
})
