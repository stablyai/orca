// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry, AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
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

describe('folderProps pressed flags + barProps.empty (341 证伪 D)', () => {
  it('N: nothing pressed, no bar; G: globalPressed true on every folder, folderPressed false', async () => {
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
  })

  it('F(a): folderPressed only on a, globalPressed false everywhere', async () => {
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
    expect(h.barProps()!.props, 'bar shows F(a)').toMatchObject({ global: false, empty: false })
    expect(h.barProps()!.props.folders.map((f) => f.id)).toEqual(['f-a'])
  })

  it('empty is false while a hit shows (G, F(a), F(a)+F(b)): a zero-hit F source never empties the list on its own', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleGlobal())
    expect(h.barProps()!.props.empty, 'G with hits').toBe(false)
    await h.run(() => h.barProps()!.props.onClearAll())
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    expect(h.barProps()!.props.empty, 'F(a) has a working hit').toBe(false)
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    expect(h.barProps()!.props.empty, 'F(a)+F(b) both have a hit').toBe(false)
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    expect(h.shown(), 'F(z) hides z; a and b stay narrowed by their own F sources').toEqual({
      'f-a': ['a1'],
      'f-b': ['b1'],
      'f-c': ['c1']
    })
    expect(h.barProps()!.props.empty, 'F(z) alone does not empty').toBe(false)
  })
})

describe('S-RING-5: two F sources narrow independently', () => {
  it('F(a)+F(b): both a and b narrow to their working bot, c/z untouched', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-a').onToggleFolder())
    expect(h.shown(), 'F(a) alone: a narrowed to a1').toEqual({
      'f-a': ['a1'],
      'f-b': ['b1', 'b2'],
      'f-c': ['c1'],
      'f-z': ['z1']
    })

    await h.run(() => h.propsFor('f-b').onToggleFolder())
    expect(h.shown(), 'F(a)+F(b): both narrowed').toEqual({
      'f-a': ['a1'],
      'f-b': ['b1'],
      'f-c': ['c1'],
      'f-z': ['z1']
    })
    expect(h.propsFor('f-a')).toMatchObject({ folderPressed: true, globalPressed: false })
    expect(h.propsFor('f-b')).toMatchObject({ folderPressed: true, globalPressed: false })
    expect(h.barProps()!.props.folders.map((f) => f.id).sort(), 'bar lists both sources').toEqual(['f-a', 'f-b'])

    // leaving b only: a stays narrowed, b goes back to its full members.
    await h.run(() => h.propsFor('f-b').onToggleFolder())
    expect(h.shown(), 'F(a) after leaving F(b)').toEqual({
      'f-a': ['a1'],
      'f-b': ['b1', 'b2'],
      'f-c': ['c1'],
      'f-z': ['z1']
    })
  })

  it('counter-case: F(z)+F(c) (both without hits) hide both folders, while a/b stay as they are', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    await h.run(() => h.propsFor('f-c').onToggleFolder())
    expect(h.shown(), 'both no-hit sources hidden').toEqual({
      'f-a': ['a1', 'a2'],
      'f-b': ['b1', 'b2']
    })
    expect(h.propsFor('f-z').folderPressed, 'z still pressed').toBe(true)
    expect(h.propsFor('f-c').folderPressed, 'c still pressed').toBe(true)
  })
})

describe('S-ZERO: a filter with zero hits never exits by itself', () => {
  it('S-ZERO-1: F(z) with no hit stays pressed and keeps the bar (z hidden, others untouched); only an explicit clear returns to N', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    expect(h.shown(), 'F(z): z hidden, a/b/c keep their normal contents').toEqual({
      'f-a': ['a1', 'a2'],
      'f-b': ['b1', 'b2'],
      'f-c': ['c1']
    })
    expect(h.barProps(), 'bar stays').not.toBeNull()
    expect(h.barProps()!.props).toMatchObject({ global: false, empty: false })
    expect(h.propsFor('f-z').folderPressed, 'z still pressed').toBe(true)
    // N state still reachable only by an explicit exit.
    await h.run(() => h.barProps()!.props.onClearFolder('f-z'))
    expect(h.barProps(), 'explicit clear returns to N').toBeNull()
    expect(h.shown()['f-z']).toEqual(['z1'])
  })

  it('S-ZERO-2: G with no working bot anywhere keeps G on and shows empty', async () => {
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
    >
    expect(bar, 'G no-hit keeps bar').not.toBeNull()
    expect(bar.props).toMatchObject({ global: true, empty: true })
    expect(fresh.result.current!.filter.visibleRows, 'G no-hit: no rows').toEqual([])
    expect(fresh.result.current!.filter.folderProps(rowA()), 'G no-hit: G still pressed').toMatchObject({
      globalPressed: true,
      folderPressed: false
    })
  })

  it('S-ZERO-3: G+F(z) stays G+F(z) (z hidden, G hits kept); leaving F(z) leaves G intact; leaving G leaves F(z)', async () => {
    const h = mountFilter()
    await h.run(() => h.propsFor('f-z').onToggleGlobal())
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    // G + F(z): z follows F (hidden), a/b/c follow G (a/b narrow, c has no hit → hidden).
    expect(h.shown(), 'G+F(z)').toEqual({
      'f-a': ['a1'],
      'f-b': ['b1']
    })
    expect(h.barProps()!.props).toMatchObject({ global: true, empty: false })
    await h.run(() => h.propsFor('f-z').onToggleFolder())
    expect(h.current().filter.filterBar, 'F(z) left, G stays').not.toBeNull()
    expect(h.barProps()!.props).toMatchObject({ global: true, empty: false })
    expect(h.shown()).toEqual({ 'f-a': ['a1'], 'f-b': ['b1'] })
  })
})
