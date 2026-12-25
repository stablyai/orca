// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry, AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { useBotFolders, saveFolders } from './folders/bot-folder-storage'
import type { FolderLayout, FolderRow } from './folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import type { FolderFilterBar } from './FolderFilterBar'
import { useFolderFilter } from './use-folder-filter'

// The real hook path (S-FOLD-1/2/3/5/6/7/8 and S-COL/N-态 collapse/expand): useFolderFilter drives
// the shared layout through saveFolders (localStorage + notify). happy-dom supplies both.
const KEY = 'orca.botSidebarFolders.v1'
const leaf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

// Fixture: a, b, c hold a working bot (G hits); d does not.
//   N folds: a open, b folded, c folded, d open.
const N_FOLDS: Record<string, boolean> = { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }
const BOT_HOMES: Record<string, string> = { a1: 'h-a1', b1: 'h-b1', c1: 'h-c1', d1: 'h-d1' }
const STATE_OF: Record<string, AgentStatusState> = { 'h-a1': 'working', 'h-b1': 'working', 'h-c1': 'working', 'h-d1': 'done' }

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
    { id: 'f-c', keys: ['c1'] },
    { id: 'f-d', keys: ['d1'] }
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

/** Renders useBotFolders + useFolderFilter on one layout, as the sidebar does. */
function mountFilter() {
  const hook = renderHook(() => {
    const layout = useBotFolders(true)
    const rows = rowsOf(layout)
    return { layout, filter: useFolderFilter(rows) }
  })
  const current = () => hook.result.current!
  const rowOf = (id: string): FolderRow<Entry> => rowsOf(current().layout).find((r) => r.folder.id === id)!
  /** The filter bar element's typed props (ReactNode → ReactElement<FolderFilterBar props>). */
  const barProps = () =>
    current().filter.filterBar as React.ReactElement<React.ComponentProps<typeof FolderFilterBar>>
  const propsFor = (id: string) => current().filter.folderProps(rowOf(id))
  /** Runs a handler on the real hook and lets saveFolders' promise + store notify land. */
  const run = async (fn: () => void): Promise<void> => {
    await act(async () => {
      fn()
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
  }
  return { ...hook, current, rowOf, barProps, propsFor, run }
}

function stubWindow(): void {
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  vi.stubGlobal('api', { ui: { set: async () => {} } })
}

beforeEach(() => {
  stubWindow()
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

/** Waits (condition, not a fixed sleep) until the shared layout's folds are `want`. */
async function expectFolds(h: ReturnType<typeof mountFilter>, want: Record<string, boolean>, what: string): Promise<void> {
  await vi.waitFor(
    () => {
      const got = folds(h.current().layout)
      expect(got, `${what}: folds`).toEqual(want)
    },
    { timeout: 2000, interval: 10 }
  )
}

describe('useFolderFilter fold snapshots (S-FOLD-1/2/6/9, the O15 sequence)', () => {
  it('N → F(a) → G+F(a) → leave G → leave F(a): each exit restores its own source and replays the one still active', async () => {
    const h = mountFilter()
    expect(folds(h.current().layout)).toEqual({ 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false })

    // F(a): a unfolds (R1=A); S0_N = S0_F(a) = N folds.
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after F(a)')

    // G+F(a): G opens every hit folder (a, b, c); S0_G = the F(a) folds.
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G+F(a)')

    // Leave G only: S0_G restored (b, c folded again), F(a) replayed (a open) — S-FOLD-6.
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after leaving G → F(a)')
    expect(h.propsFor('f-a').folderPressed, 'still filtering F(a): a pressed').toBe(true)
    expect(h.current().filter.filterBar, 'S-EXIT-6: F(a) with hits has no bar').toBeNull()

    // Leave F(a): back to N → S0_N.
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after leaving F(a) → N')
    expect(h.current().filter.filterBar, 'filter bar gone in N').toBeNull()
  })
})

describe('S-FOLD-7: leaving F(b) inside G restores S0_F(b) and replays the still-active G', () => {
  it('a manual fold inside G+F(b) is dropped when F(b) exits; G hit folders are open again', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G')

    await h.run(() => h.propsFor('f-b').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G+F(b)')

    // User folds c by hand while G+F(b) is on (not a snapshot write, S-FOLD-3).
    await act(async () => {
      await saveFolders((layout) => ({
        ...layout,
        folders: layout.folders.map((f) => (f.id === 'f-c' ? { ...f, folded: true } : f))
      }))
    })
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': true, 'f-d': false }, 'after manual fold of c')

    // Leave F(b): S0_F(b) (all open at entry) + replay G hits (a, b, c) → c open again.
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after leaving F(b) → G')
    expect(h.propsFor('f-a').globalPressed, 'G still pressed on every folder').toBe(true)
    expect(h.current().filter.filterBar, 'S-EXIT-6: G has no bar').toBeNull()

    // Leave G → N restores S0_N (b, c folded as they were before any filter).
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after leaving G → N')
  })
})

describe('S-FOLD-3: manual folds during a filter never enter a snapshot', () => {
  it('a manual fold in G is undone by the S0_N restore on leaving to N', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G')

    // Manual fold of a (open in S0_N) while G is on.
    await act(async () => {
      await saveFolders((layout) => ({
        ...layout,
        folders: layout.folders.map((f) => (f.id === 'f-a' ? { ...f, folded: true } : f))
      }))
    })
    await expectFolds(h, { 'f-a': true, 'f-b': false, 'f-c': false, 'f-d': false }, 'after manual fold of a')

    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after leaving G → N (S0_N)')
  })
})

describe('S-FOLD-5 / S-COL-10 / S-COL-11 / R17 / R18: 全部收起 rewrites every snapshot to COL', () => {
  it('collapse-all inside G rewrites S0_N → the full exit lands on all folded, and session layer stays folded (S-FOLD-8)', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G')

    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after 全部收起 in G')
    const groupsAfterCollapse = useAppStore.getState().collapsedGroups
    expect([...groupsAfterCollapse].sort(), 'session folds recorded by 全部收起 (S-COL-3)').toEqual(
      ['h-a1', 'h-b1', 'h-c1', 'h-d1'].map((home) => `lineage:folder:${home}`).sort()
    )

    // Leave G → N: S0_N is COL now, so all stay folded; the bot-row session folds are not touched (S-FOLD-8).
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after leaving G → N (COL)')
    expect(useAppStore.getState().collapsedGroups).toBe(groupsAfterCollapse)
  })

  it('counter-case: the same exit without 全部收起 restores S0_N (a open, b/c folded, d open)', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G')
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after leaving G → N (S0_N)')
  })

  it('R18: after 全部收起 inside G+F(b), leaving F(b) replays nothing — still all folded', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G+F(b)')

    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after 全部收起')

    // Leave F(b) → G: COL wins, no replay.
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after leaving F(b) → G (R18)')

    // Then leave G → N: S0_N = COL.
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after leaving G → N')
  })

  it('counter-case: without 全部收起, leaving F(b) back to G replays G hits (a, b, c open)', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G+F(b)')
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after leaving F(b) → G')
  })
})

describe('S-EXIT-3 (was S-CLR-4/5/6): the pressed badge leaves one source at a time with its own snapshot; the empty-state Exit filter clears all', () => {
  it('toggling the pressed global badge in G+F(a) → F(a): S0_G + replay F(a) (b, c fold back)', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after F(a)')
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G+F(a)')

    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after toggling G off → F(a)')
    expect(h.propsFor('f-a')).toMatchObject({ globalPressed: false, folderPressed: true })
  })

  it('toggling the pressed spinner badge of a in G+F(a) → G: S0_F(a) + replay G hits (a, b, c open)', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G+F(a)')

    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after toggling F(a) off → G')
    expect(h.propsFor('f-a')).toMatchObject({ globalPressed: true, folderPressed: false })
  })

  it('S-EXIT-5: the empty-state Exit filter (clearAll) in G with zero hits anywhere → N: restores S0_N', async () => {
    // G alone with every bot idle → no row at all (no pressed folder badge on screen) → the
    // empty-state row shows; its Exit filter calls clearAll.
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G')
    await act(async () => {
      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses(
          statusEntries().map(([k, e]) => [k, { ...e, state: 'done' as AgentStatusState }])
        ) as never
      })
    })
    expect(h.current().filter.visibleRows, 'G zero hits: no rows').toEqual([])
    expect(h.barProps().props, 'S-EXIT-5: empty-state row').toMatchObject({ empty: true })
    await h.run(() => h.barProps().props.onClearAll())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after Exit filter → N (S0_N)')
    expect(h.current().filter.filterBar).toBeNull()
  })
})

describe('S-COL-22 / S-COL-23 / S-COL-28 / S-COL-29: 全部展开 opens visible folders only, no snapshot rewrite', () => {
  it('in G after 全部收起: visible hit folders open; the hidden folder stays folded', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after 全部收起 in G')
    expect(
      h.current().filter.visibleRows.map((r) => (r.kind === 'folder' ? r.folder.id : r.id)),
      'G visible set (d hidden)'
    ).toEqual(['f-a', 'f-b', 'f-c'])

    await h.run(() => h.current().filter.expandAllFolders())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': true }, 'after 全部展开 in G')
    // S-COL-29: session layer folds recorded by 全部收起 are untouched by 全部展开.
    expect([...useAppStore.getState().collapsedGroups].sort()).toEqual(
      ['h-a1', 'h-b1', 'h-c1', 'h-d1'].map((home) => `lineage:folder:${home}`).sort()
    )
  })

  it('S-COL-28: 全部展开 inside F(a) does not rewrite snapshots — leaving to N still restores S0_N', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after F(a)')
    // Visible set in F(a) = every folder (others keep their normal contents).
    await h.run(() => h.current().filter.expandAllFolders())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after 全部展开 in F(a)')

    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after leaving F(a) → N (S0_N)')
  })

  it('S-COL-7: 全部收起 in N leaves the filter at N (no bar, no rows change)', async () => {
    const h = mountFilter()
    const before = h.current().filter.visibleRows.map((r) => (r.kind === 'folder' ? r.folder.id : r.id))
    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after 全部收起 in N')
    expect(h.current().filter.filterBar, 'no filter bar in N').toBeNull()
    expect(h.current().filter.visibleRows.map((r) => (r.kind === 'folder' ? r.folder.id : r.id))).toEqual(before)
  })
})

describe('S-COL-26 / R21 / S-COL-31: both fold-all actions stay callable with nothing to change (never disabled)', () => {
  it('N all-folded: 全部收起 again is a no-op (still all folded), and the action is still a function', async () => {
    const h = mountFilter()
    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after first 全部收起')
    expect(typeof h.current().filter.collapseAllFolders, 'still callable when nothing can collapse').toBe('function')
    expect(typeof h.current().filter.expandAllFolders, 'expand still callable').toBe('function')
    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after second 全部收起 (idempotent)')
  })

  it('N all-open: 全部展开 again is a no-op (still all open), and the action is still a function', async () => {
    const h = mountFilter()
    await h.run(() => h.current().filter.expandAllFolders())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after first 全部展开')
    expect(typeof h.current().filter.expandAllFolders, 'still callable when nothing can expand').toBe('function')
    await h.run(() => h.current().filter.expandAllFolders())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after second 全部展开 (idempotent)')
  })

  it('S-COL-31: 全部展开 then 全部收起 in N: both act on every folder, filter state stays N', async () => {
    const h = mountFilter()
    await h.run(() => h.current().filter.expandAllFolders())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after 全部展开 in N')
    expect(h.current().filter.filterBar).toBeNull()
    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after 全部收起 in N')
    expect(h.current().filter.filterBar).toBeNull()
  })
})

describe('R18 "不重放 lasts until the next source is entered" + S-FOLD-7 replay (v7 WB-1)', () => {
  it('N → G → F(a) → 全部收起 → leave F(a) (R18: stays folded) → enter F(b) (clears col) → leave F(b) → G hits replay open', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G')
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G+F(a)')

    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after 全部收起 in G+F(a)')

    // Leave F(a), G stays: R18 → no replay, stays folded.
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after leaving F(a) → G (R18 no replay)')

    // Enter F(b), a new source: clears col; b unfolds (F entry unfold).
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    await expectFolds(h, { 'f-a': true, 'f-b': false, 'f-c': true, 'f-d': true }, 'after entering F(b): b opens, rest stay folded')

    // Leave F(b) → G active again: replay G hits = a, b, c (d stays folded — no working bot).
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': true }, 'after leaving F(b) → G: replay G hits')
    expect(h.propsFor('f-a').globalPressed, 'G still pressed on every folder').toBe(true)
    expect(h.current().filter.filterBar, 'S-EXIT-6: G has no bar').toBeNull()
  })

  it('R18 反例（紧邻）：不进入新来源时退 F(a) 后仍不重放（保持全折叠，G hits 不弹回）', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': false }, 'after G+F(a)')
    await h.run(() => h.current().filter.collapseAllFolders())
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after leaving F(a) → G (R18 no replay)')
  })

  it('entering G after F(a)+全部收起 also ends R18 (toggleGlobal side): leaving F(a) then replays G hits', async () => {
    // F(a) → 全部收起 (col=true) → enter G (col:false; G's entry unfold opens a, b, c) → leave F(a):
    // base = S0_F(a) = COL, replay = active G hits (a, b, c) → a, b, c open, d folded.
    // Without the toggleGlobal col reset this lands on base=COL with no replay → all folded.
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': true, 'f-c': true, 'f-d': false }, 'after F(a)')
    await h.run(() => h.current().filter.collapseAllFolders())
    await expectFolds(h, { 'f-a': true, 'f-b': true, 'f-c': true, 'f-d': true }, 'after 全部收起 in F(a)')
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': true }, 'after entering G: G entry unfold opens hits')
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await expectFolds(h, { 'f-a': false, 'f-b': false, 'f-c': false, 'f-d': true }, 'after leaving F(a) → G: replay G hits')
  })
})
