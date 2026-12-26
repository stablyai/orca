// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry, AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { useBotFolders } from './folders/bot-folder-storage'
import type { FolderLayout, FolderRow } from './folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import type { FolderFilterBar } from './FolderFilterBar'
import { useFolderFilter } from './use-folder-filter'

// Props + narrowing + zero-hit behaviour of useFolderFilter on a layout with mixed members:
//   f-a: a1 working, a2 done   f-b: b1 working, b2 done   f-c: c1 done (no working bot)
//   f-z: z1 done (no working bot, never a hit)
const KEY = 'orca.botSidebarFolders.v1'
const leaf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const BOT_IDS = ['a1', 'a2', 'b1', 'b2', 'c1', 'z1'] as const
const STATE_OF: Record<string, AgentStatusState> = {
  a1: 'working',
  a2: 'done',
  b1: 'working',
  b2: 'done',
  c1: 'done',
  z1: 'done'
}
const homeIdOf = (id: string): string => `h-${id}`
const BOTS: Record<string, Entry> = Object.fromEntries(
  BOT_IDS.map((id) => [
    id,
    {
      kind: 'bot',
      id,
      bot: makeTestBot({ id, name: id, folderWorkspaceId: homeIdOf(id), paused: false }),
      home: makeFolderWorkspace({ id: homeIdOf(id), folderPath: `/bots/${id}` })
    } as Entry
  ])
)

function writeLayout(): void {
  const folders = [
    { id: 'f-a', keys: ['a1', 'a2'] },
    { id: 'f-b', keys: ['b1', 'b2'] },
    { id: 'f-c', keys: ['c1'] },
    { id: 'f-z', keys: ['z1'] }
  ].map(({ id, keys }) => ({ id, name: id, icon: 'Layers', folded: false, keys }))
  localStorage.setItem(KEY, JSON.stringify({ folders, loose: [] }))
}

function statusEntries(): [string, AgentStatusEntry][] {
  const out: [string, AgentStatusEntry][] = []
  let n = 0
  for (const id of BOT_IDS) {
    const homeId = homeIdOf(id)
    const paneKey = `tab-${homeId}:${leaf(++n)}`
    out.push([
      paneKey,
      {
        paneKey,
        worktreeId: folderWorkspaceKey(homeId),
        state: STATE_OF[id]!,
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

/** Visible rows as folder id → member ids (a bare bot row shows as its own id). */
const view = (rows: readonly (FolderRow<Entry> | Entry)[]): Record<string, string[]> =>
  Object.fromEntries(
    rows.map((row) =>
      row.kind === 'folder'
        ? [row.folder.id, row.members.map((m) => m.id)]
        : [`bot:${row.id}`, [row.id]]
    )
  )

function mountFilter() {
  const hook = renderHook(() => {
    const layout = useBotFolders(true)
    const rows = rowsOf(layout)
    return { layout, filter: useFolderFilter(rows) }
  })
  const current = () => hook.result.current!
  const rowOf = (id: string): FolderRow<Entry> => rowsOf(current().layout).find((r) => r.folder.id === id)!
  const barProps = () =>
    current().filter.filterBar as React.ReactElement<React.ComponentProps<typeof FolderFilterBar>> | null
  const propsFor = (id: string) => current().filter.folderProps(rowOf(id))
  const shown = () => view(current().filter.visibleRows)
  const run = async (fn: () => void): Promise<void> => {
    await act(async () => {
      fn()
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
  }
  return { ...hook, current, barProps, propsFor, shown, run }
}

beforeEach(() => {
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  vi.stubGlobal('api', { ui: { set: async () => {} } })
  localStorage.clear()
  writeLayout()
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses(statusEntries()) as never,
    collapsedGroups: new Set<string>()
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('folderProps pressed flags + filterBar (12-26: no clear bar, empty-state row only)', () => {
  it('N: nothing pressed, no filterBar; G: globalPressed true on every folder, folderPressed false, no filterBar (pressed badges are the exit)', async () => {
    const h = mountFilter()
    expect(h.propsFor('f-a'), 'N: no source pressed').toMatchObject({
      globalPressed: false,
      folderPressed: false
    })
    expect(h.barProps(), 'N: no filter bar').toBeNull()

    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    for (const id of ['f-a', 'f-b', 'f-c', 'f-z']) {
      expect(h.propsFor(id), `G: ${id} sees globalPressed only`).toMatchObject({
        globalPressed: true,
        folderPressed: false
      })
    }
    expect(h.barProps(), 'S-EXIT-6: G with hits has no bar').toBeNull()
  })

  it('F(a): folderPressed only on a, globalPressed false everywhere, no filterBar (S-RING-5 no extra row)', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    expect(h.propsFor('f-a'), 'F(a): a pressed, not global').toMatchObject({
      folderPressed: true,
      globalPressed: false
    })
    expect(h.propsFor('f-b'), 'F(a): b not pressed').toMatchObject({
      folderPressed: false,
      globalPressed: false
    })
    expect(h.barProps(), 'S-EXIT-6: F(a) with hits has no bar').toBeNull()
  })

  it('S-EXIT-7: 退出筛选 only appears when no pressed folder badge is on screen; G, F(a), F(a)+F(b) with hits have none', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    expect(h.barProps(), 'G with hits').toBeNull()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    expect(h.barProps(), 'F(a) has a hit').toBeNull()
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    expect(h.barProps(), 'F(a)+F(b) both have hits').toBeNull()
    expect(h.shown()).toEqual({
      'f-a': ['a1'],
      'f-b': ['b1'],
      'f-c': ['c1'],
      'f-z': ['z1']
    })
  })
})

describe('S-EXIT-4 / S-RING-3: an F(a) folder with zero hits stays as an empty-member row (its pressed 0 spinner is the exit)', () => {
  it('F(z): z stays in place with members [] and all [z1]; a/b/c untouched; no clear bar', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    expect(h.shown(), 'F(z): z kept empty, a/b/c keep their normal contents').toEqual({
      'f-a': ['a1', 'a2'],
      'f-b': ['b1', 'b2'],
      'f-c': ['c1'],
      'f-z': []
    })
    const zRow = h.current().filter.visibleRows.find(
      (r) => r.kind === 'folder' && r.folder.id === 'f-z'
    )
    expect(zRow?.kind, 'z row is still listed').toBe('folder')
    expect(
      zRow?.kind === 'folder' && (zRow as { all?: Entry[] }).all?.map((m) => m.id),
      'all keeps every member'
    ).toEqual(['z1'])
    expect(h.propsFor('f-z').folderPressed, 'z still pressed → its 0 spinner renders (S-EXIT-2)').toBe(true)
    expect(h.barProps(), 'S-EXIT-6 / S-EXIT-7: no bar, z row holds the exit').toBeNull()
  })

  it('F(z)+F(c): both zero-hit folders stay as empty rows (counter-case to the old hide-both)', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    await h.run(() => h.propsFor('f-c').onToggleFolder())
    expect(h.shown(), 'both zero-hit folders kept empty; a/b untouched').toEqual({
      'f-a': ['a1', 'a2'],
      'f-b': ['b1', 'b2'],
      'f-c': [],
      'f-z': []
    })
    expect(h.propsFor('f-z').folderPressed, 'z still pressed').toBe(true)
    expect(h.propsFor('f-c').folderPressed, 'c still pressed').toBe(true)
    expect(h.barProps(), 'no bar: two pressed 0 spinners are on screen').toBeNull()
  })

  it('S-RING-5 (hook level): F(a)+F(b) both pressed; leaving F(b) keeps F(a) pressed and a still narrowed', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    expect(h.propsFor('f-a'), 'F(a)+F(b): both pressed').toMatchObject({
      folderPressed: true,
      globalPressed: false
    })
    expect(h.propsFor('f-b'), 'F(a)+F(b): b pressed').toMatchObject({
      folderPressed: true,
      globalPressed: false
    })
    expect(h.shown(), 'F(a)+F(b) narrows each F folder to its working bot').toEqual({
      'f-a': ['a1'],
      'f-b': ['b1'],
      'f-c': ['c1'],
      'f-z': ['z1']
    })
    // Leave F(b): F(a) stays pressed, a stays narrowed, b returns to its full members.
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    expect(h.propsFor('f-b'), 'after leaving F(b): b unpressed').toMatchObject({
      folderPressed: false,
      globalPressed: false
    })
    expect(h.propsFor('f-a'), 'after leaving F(b): a still pressed').toMatchObject({
      folderPressed: true,
      globalPressed: false
    })
    expect(h.shown(), 'after leaving F(b): a still narrowed, b back to all members').toEqual({
      'f-a': ['a1'],
      'f-b': ['b1', 'b2'],
      'f-c': ['c1'],
      'f-z': ['z1']
    })
  })

  it('S-ZERO-3 (hook level): G+F(z) → exit F(z) keeps G pressed, a/b still narrowed by G, z no longer pressed', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-z').onToggleGlobal())
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    expect(h.propsFor('f-z'), 'G+F(z): z pressed on top of G').toMatchObject({
      folderPressed: true,
      globalPressed: true
    })
    expect(h.shown(), 'G+F(z): z kept empty, a/b narrowed by G').toEqual({
      'f-a': ['a1'],
      'f-b': ['b1'],
      'f-z': []
    })
    // Leave F(z): G stays on; z is no longer pressed, a/b keep their G narrowing, c stays dropped.
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    expect(h.propsFor('f-z'), 'after leaving F(z): z G-pressed only').toMatchObject({
      folderPressed: false,
      globalPressed: true
    })
    expect(h.propsFor('f-a'), 'after leaving F(z): a still G-pressed').toMatchObject({
      folderPressed: false,
      globalPressed: true
    })
    expect(h.shown(), 'after leaving F(z): G only → a/b narrowed, c/z dropped').toEqual({
      'f-a': ['a1'],
      'f-b': ['b1']
    })
  })

  it('G + F(z): z follows F (kept empty), a/b narrowed by G, c dropped by G', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-z').onToggleGlobal())
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    expect(h.shown(), 'G+F(z)').toEqual({
      'f-a': ['a1'],
      'f-b': ['b1'],
      'f-z': []
    })
    expect(h.barProps(), 'no bar: z pressed spinner and a/b pressed dots are on screen').toBeNull()
  })
})

describe('S-EXIT-1 / S-EXIT-3 / S-EXIT-5: zero-hit states stay on the filter until the user exits, never on their own', () => {
  it('S-ZERO-1 / S-ZERO-2: F(z) zero-hit stays pressed and is exited only by toggling z again', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    expect(h.propsFor('f-z').folderPressed, 'z still pressed after its hit count is 0').toBe(true)
    expect(h.shown()['f-z'], 'z row kept').toEqual([])
    // S-EXIT-3: the pressed 0 spinner's click is the same toggle → back to N.
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    expect(h.propsFor('f-z').folderPressed, 'toggled off').toBe(false)
    expect(h.shown()['f-z']).toEqual(['z1'])
    expect(h.barProps(), 'back to N: no bar').toBeNull()
  })

  it('S-EXIT-5: G with no working bot anywhere and no loose row shows the empty-state row; Exit filter clears all to N', async () => {
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses(
        statusEntries().map(([k, e]) => [k, { ...e, state: 'done' as AgentStatusState }])
      ) as never
    })
    const fresh = renderHook(() => {
      const layout = useBotFolders(true)
      return { layout, filter: useFolderFilter(rowsOf(layout)) }
    })
    const rowA = () => rowsOf(fresh.result.current!.layout).find((r) => r.folder.id === 'f-a')!
    await act(async () => {
      fresh.result.current!.filter.folderProps(rowA()).onToggleGlobal()
    })
    await act(async () => {
      await Promise.resolve()
    })
    const bar = fresh.result.current!.filter.filterBar as React.ReactElement<
      React.ComponentProps<typeof FolderFilterBar>
    > | null
    expect(bar, 'G no-hit: empty-state row').not.toBeNull()
    expect(bar!.props, 'S-EMPTY-1: note + Exit filter').toMatchObject({ empty: true })
    expect(fresh.result.current!.filter.visibleRows, 'G no-hit: no rows').toEqual([])
    expect(fresh.result.current!.filter.folderProps(rowA()), 'G no-hit: G still pressed').toMatchObject({
      globalPressed: true,
      folderPressed: false
    })
    // S-EXIT-5: Exit filter = clearAll → back to N, all rows back.
    await act(async () => {
      bar!.props.onClearAll()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(fresh.result.current!.filter.filterBar, 'cleared to N: no bar').toBeNull()
    expect(fresh.result.current!.filter.visibleRows.length, 'N shows every folder again').toBe(4)
  })

  it('S-EXIT-5 loose-only exception (12-26 clarification): G with only loose working bots shows Exit filter without the no-match note', async () => {
    // No folders at all: only one loose working bot. G keeps it, and there is no folder badge on screen.
    localStorage.setItem(KEY, JSON.stringify({ folders: [], loose: [] }))
    const looseEntry = BOTS['a1']!
    const fresh = renderHook(() => useFolderFilter([looseEntry]))
    const looseToggle = () => {
      fresh.result.current!.folderProps({
        kind: 'folder',
        id: 'folder:none',
        folder: { id: 'none', name: 'none', icon: 'Layers', folded: false, keys: [] },
        members: []
      } as FolderRow<Entry>).onToggleGlobal()
    }
    await act(async () => {
      looseToggle()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(fresh.result.current!.visibleRows.map((r) => r.id), 'loose working bot stays under G').toEqual(['a1'])
    const bar = fresh.result.current!.filterBar as React.ReactElement<
      React.ComponentProps<typeof FolderFilterBar>
    > | null
    expect(bar, 'no pressed badge on screen → Exit filter fallback').not.toBeNull()
    expect(
      bar!.props.empty,
      'S-EXIT-5 loose-only exception: a row is visible, so no "no match" note (Exit button only)'
    ).toBe(false)
    await act(async () => {
      bar!.props.onClearAll()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(fresh.result.current!.filterBar, 'cleared to N').toBeNull()
  })
})
