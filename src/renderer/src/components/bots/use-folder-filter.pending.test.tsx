// @vitest-environment happy-dom
// CR4-4: a failed restore leaves `pending`; 全部收起 (collapse all) must drop it, or the
// layout subscription retries the stale restore once the collapse lands and re-opens the folder.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { useBotFolders, saveFolders } from './folders/bot-folder-storage'
import type { FolderLayout, FolderRow } from './folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import type { FolderFilterBar } from './FolderFilterBar'
import { useFolderFilter } from './use-folder-filter'

const KEY = 'orca.botSidebarFolders.v1'
const leaf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

// a, b, c all hold a working bot (G hits).
const N_FOLDS: Record<string, boolean> = { 'f-a': false, 'f-b': true, 'f-c': true }
const BOT_HOMES: Record<string, string> = { a1: 'h-a1', b1: 'h-b1', c1: 'h-c1' }
const STATE_OF: Record<string, 'working' | 'done'> = { 'h-a1': 'working', 'h-b1': 'working', 'h-c1': 'working' }

const BOTS: Record<string, Entry> = Object.fromEntries(
  Object.entries(BOT_HOMES).map(([id, homeId]) => [
    id,
    {
      kind: 'bot',
      id,
      bot: makeTestBot({ id, name: id, folderWorkspaceId: homeId, paused: false }),
      home: makeFolderWorkspace({ id: homeId, folderPath: `/bots/${id}` })
    } as Entry
  ])
)

function writeLayout(folds: Record<string, boolean>): void {
  const folders = [
    { id: 'f-a', keys: ['a1'] },
    { id: 'f-b', keys: ['b1'] },
    { id: 'f-c', keys: ['c1'] }
  ].map(({ id, keys }) => ({ id, name: id, icon: 'Layers', folded: folds[id]!, keys }))
  localStorage.setItem(KEY, JSON.stringify({ folders, loose: [] }))
}

function statusEntries(): [string, AgentStatusEntry][] {
  const out: [string, AgentStatusEntry][] = []
  let n = 0
  for (const homeId of Object.values(BOT_HOMES)) {
    const paneKey = `tab-${homeId}:${leaf(++n)}`
    out.push([
      paneKey,
      {
        paneKey,
        worktreeId: folderWorkspaceKey(homeId),
        state: STATE_OF[homeId]!,
        prompt: '',
        stateStartedAt: 1,
        updatedAt: 1,
        stateHistory: []
      }
    ])
  }
  return out
}

const rowsOf = (layout: FolderLayout): FolderRow<Entry>[] =>
  layout.folders.map((folder) => ({
    kind: 'folder' as const,
    id: `folder:${folder.id}`,
    folder,
    members: folder.keys.map((key) => BOTS[key]!).filter(Boolean)
  }))

const folds = (layout: FolderLayout): Record<string, boolean> =>
  Object.fromEntries(layout.folders.map((f) => [f.id, f.folded]))

// The lock request is switched to fail (armed) to reproduce the failed restore of CR4-4.
let failNextLock = false
function stubWindow(): void {
  vi.stubGlobal('navigator', {
    locks: {
      request: async (_: string, run: () => boolean) => {
        if (failNextLock) {
          failNextLock = false
          throw new Error('save failed')
        }
        return run()
      }
    }
  })
  vi.stubGlobal('api', { ui: { set: async () => {} } })
}

function mountFilter() {
  const hook = renderHook(() => {
    const layout = useBotFolders(true)
    const rows = rowsOf(layout)
    return { layout, filter: useFolderFilter(rows) }
  })
  const current = () => hook.result.current!
  const rowOf = (id: string): FolderRow<Entry> => rowsOf(current().layout).find((r) => r.folder.id === id)!
  const barProps = () =>
    current().filter.filterBar as React.ReactElement<React.ComponentProps<typeof FolderFilterBar>>
  const propsFor = (id: string) => current().filter.folderProps(rowOf(id))
  const run = async (fn: () => void): Promise<void> => {
    await act(async () => {
      fn()
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
  }
  return { ...hook, current, barProps, propsFor, run }
}

async function expectFolds(
  h: ReturnType<typeof mountFilter>,
  want: Record<string, boolean>,
  what: string
): Promise<void> {
  await vi.waitFor(() => expect(folds(h.current().layout), what).toEqual(want), {
    timeout: 2000,
    interval: 10
  })
}

beforeEach(() => {
  stubWindow()
  failNextLock = false
  localStorage.clear()
  writeLayout(N_FOLDS)
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses(statusEntries()) as never,
    collapsedGroups: new Set<string>()
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('CR4-4: collapseAll drops a failed restore pending so it cannot re-open a folder', () => {
  it('F(a)+G → clear G fails restore → 全部收起 → later layout change keeps every folder folded', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true }, 'after F(a)')
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false }, 'after G+F(a)')

    // Clear G with the save failing: the restore target (A open, B/C folded) stays pending.
    failNextLock = true
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false }, 'failed restore left folds as they were')
    expect(h.propsFor('f-a'), 'G off, F(a) stays').toMatchObject({ globalPressed: false, folderPressed: true })

    // 全部收起 rewrites the snapshots to COL and drops pending; collapse lands folded.
    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true }, 'after 全部收起')

    // A later layout change triggers the retry effect. With pending cleared the stale restore
    // (A open, B/C folded) must not run; the list stays all folded.
    await act(async () => {
      await saveFolders((layout) => ({
        ...layout,
        folders: layout.folders.map((f) => ({ ...f, folded: true }))
      }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true }, 'stale restore must not re-open A')
  })

  it('WB-2: N with a failed S0_N restore pending → 全部收起 → the pending restore is dropped, folders stay folded', async () => {
    const h = mountFilter()
    // G opens every hit folder (a, b, c); S0_N stays {a open, b/c folded}.
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false }, 'after G')

    // Leave G with the save failing: back to N, the S0_N restore (a open, b/c folded) is pending.
    failNextLock = true
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    expect(h.propsFor('f-a').globalPressed, 'back to N').toBe(false)
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false }, 'failed restore left folds as they were')

    // 全部收起 in N supersedes the pending restore: every folder folds, and the retry effect must
    // not write S0_N back (which would re-open a).
    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true }, 'after 全部收起 in N')
    // A later layout change re-checks the retry effect: with pending cleared nothing runs.
    await act(async () => {
      await saveFolders((layout) => ({
        ...layout,
        folders: layout.folders.map((f) => ({ ...f, folded: true }))
      }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true }, 'stale S0_N restore must not re-open A')
  })

  it('counter-case: N with a failed S0_N restore pending and no 全部收起 still retries the restore on the next layout change', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false }, 'after G')
    failNextLock = true
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false }, 'failed restore left folds as they were')

    // Another writer changes the layout (e.g. a manual fold elsewhere) → retry restores S0_N.
    await act(async () => {
      await saveFolders((layout) => ({
        ...layout,
        folders: layout.folders.map((f) => ({ ...f, folded: f.id === 'f-c' }))
      }))
    })
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true }, 'retry restored S0_N (a open, b/c folded)')
  })
})

describe('WB-1 (CR6): leaving N for a filter drops a failed S0_N restore pending so the retry cannot fold it back', () => {
  it('N with a failed S0_N restore pending → enter F(a) → a later layout change keeps a open', async () => {
    writeLayout({ 'f-a': true, 'f-b': true, 'f-c': true })
    const h = mountFilter()
    // Enter F(a) from N (S0_N = all folded): a opens.
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true }, 'after F(a)')
    // Leave F(a) with the save failing: back to N with the S0_N restore (all folded) pending.
    failNextLock = true
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true }, 'failed S0_N restore left folds as they were')
    expect(h.propsFor('f-a').folderPressed, 'back to N').toBe(false)

    // Entering F(a) again is an explicit open: it drops the stale pending restore.
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    expect(h.propsFor('f-a').folderPressed, 'F(a) on').toBe(true)

    // Any later layout change notifies the retry effect. The stale all-folded S0_N must not run.
    await act(async () => {
      await saveFolders((layout) => ({
        ...layout,
        folders: layout.folders.map((f) => ({ ...f, folded: f.id === 'f-b' }))
      }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': false }, 'stale S0_N restore must not fold a back')
  })

  it('N with a failed S0_N restore pending → 全部展开 → a later layout change keeps every folder open', async () => {
    writeLayout({ 'f-a': true, 'f-b': true, 'f-c': true })
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true }, 'after F(a)')
    failNextLock = true
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true }, 'failed S0_N restore left folds as they were')

    // 全部展开 in N opens every visible folder and drops the stale pending restore (its own save
    // notification is the layout change the retry effect would react to).
    await h.run(() => h.current().filter.expandAllFolders())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false }, 'after 全部展开 in N')
    await act(async () => {
      await saveFolders((layout) => ({
        ...layout,
        folders: layout.folders.map((f) => ({ ...f, folded: false }))
      }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false }, 'stale S0_N restore must not fold back')
  })

  it('N with a failed S0_N restore pending → enter G → a later layout change keeps the hit folders open', async () => {
    writeLayout({ 'f-a': true, 'f-b': true, 'f-c': true })
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true }, 'after F(a)')
    failNextLock = true
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true }, 'failed S0_N restore left folds as they were')

    // Entering G unfolds every hit folder and drops the stale pending restore.
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    expect(h.propsFor('f-a').globalPressed, 'G on').toBe(true)
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false }, 'after G')

    await act(async () => {
      await saveFolders((layout) => ({
        ...layout,
        folders: layout.folders.map((f) => ({ ...f, folded: f.id === 'f-b' || f.id === 'f-c' }))
      }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true }, 'stale S0_N restore must not fold a back')
  })

describe('WC-1 (CR8): a pending source restore is kept inside a filter and replayed open', () => {
  it('G+F(a): leave G with the save failing → enter F(b) → the pending snapG restore is kept, b stays open, c restores folded', async () => {
    writeLayout({ 'f-a': true, 'f-b': true, 'f-c': true })
    const h = mountFilter()
    // Enter G: all three hit folders open (snapG = all folded), then add F(a).
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false }, 'after G+F(a)')
    // Leave G with the save failing: F(a) stays active with snapG's restore (b/c folded, a open) pending.
    failNextLock = true
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    expect(h.propsFor('f-a').globalPressed, 'G off').toBe(false)
    expect(h.propsFor('f-a').folderPressed, 'F(a) still on').toBe(true)
    // Meanwhile G opened f-b before the failure; simulate the layout having f-b open (save failed so it
    // landed nowhere; the pending restore is what carries the state). Enter F(b): the pending restore
    // must be KEPT (not dropped) with its replay widened to a and b.
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    expect(h.propsFor('f-b').folderPressed, 'F(b) on').toBe(true)
    // A later layout change notifies the retry effect: the pending snapG restore lands, a and b stay open.
    await act(async () => {
      await saveFolders((layout) => ({
        ...layout,
        folders: layout.folders.map((f) => ({ ...f, folded: f.id === 'f-b' }))
      }))
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': true }, 'pending snapG restore kept, replay widened to a and b')
  })
})
})
