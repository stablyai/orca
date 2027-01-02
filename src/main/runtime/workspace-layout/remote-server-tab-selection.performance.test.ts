// Perf contract (PR #81197, STA-34463): switching tabs on a paired desktop must not serialize
// unsaved drafts, from any window, and must still save every window's selection.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { RemoteServerDesktopOverlayStore } from './remote-server-desktop-overlay-store'

const ENV = 'env-1'
const WS = 'repo::/ws'
const DRAFT_KEY = `${WS}\0/ws/a.ts`

const select = (groupId: string, activeTabId: string) => ({
  tabSelectionSet: {
    [WS]: { activeGroupId: groupId, groups: { [groupId]: { activeTabId, recentTabIds: [] } } }
  }
})

it('saves tab switches from two windows without reading a draft', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-tab-selection-perf-'))
  const open = async (): Promise<RemoteServerDesktopOverlayStore> => {
    const store = new RemoteServerDesktopOverlayStore()
    store.initialize(dir)
    await store.ready()
    return store
  }
  try {
    const seeded = await open()
    seeded.applyPatch(ENV, 'main', {
      draftsSet: {
        [DRAFT_KEY]: {
          filePath: '/ws/a.ts',
          relativePath: 'a.ts',
          worktreeId: WS,
          language: 'typescript',
          dirtyDraftContent: 'unsaved'
        }
      }
    })
    seeded.dispose()

    const store = await open()
    let draftReads = 0
    Object.defineProperty(
      store.getMerged(ENV)!.openFilesWithDrafts![WS]![0]!,
      'dirtyDraftContent',
      {
        enumerable: true,
        get: () => {
          draftReads += 1
          return 'unsaved'
        }
      }
    )
    store.applyPatch(ENV, 'main', select('g-1', 'tab-a'))
    store.applyPatch(ENV, 'window-2', select('g-2', 'tab-b'))
    store.applyPatch(ENV, 'main', select('g-1', 'tab-c'))
    store.dispose()
    expect(draftReads).toBe(0)

    const reloaded = await open()
    const saved = reloaded.getMerged(ENV)
    expect(saved?.openFilesWithDrafts?.[WS]?.[0]?.dirtyDraftContent).toBe('unsaved')
    expect(saved?.tabSelectionByWorktree?.[WS]?.groups).toEqual({
      'g-1': { activeTabId: 'tab-c', recentTabIds: [] },
      'g-2': { activeTabId: 'tab-b', recentTabIds: [] }
    })
    reloaded.dispose()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
