import { describe, expect, it } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AppStateView } from '@/store/retained-views/app-state-view'
import type { AgentStatusEntry, AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { FolderRow } from './folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import {
  NO_FILTER,
  createRowsReader,
  hitFolderIds,
  needsYouProbe,
  rowMembers,
  workingBotIds,
  type FolderFilterState,
  type FolderListRow,
  type NeedsYouProbe
} from './folder-filter-state'

// S-DOT-7 (87-rule spec, O18 A-折中) — an independent round written from the rule text, not from
// folder-filter-state.needs.test.ts: the mixed working+needs-you folder, G+F(a) coexist, the
// needs-you 1→0→1 round trip, order, groups, the narrowed-row cache and the working-only hits.

const leaf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function viewWithSessions(sessions: Record<string, AgentStatusState[]>): AppStateView {
  const tabsByWorktree: Record<string, unknown[]> = {}
  const rows: [string, AgentStatusEntry][] = []
  let n = 0
  for (const [homeId, states] of Object.entries(sessions)) {
    const wk = folderWorkspaceKey(homeId)
    const tabId = `tab-${homeId}`
    const leaves = states.map(() => leaf(++n))
    tabsByWorktree[wk] = [
      {
        id: tabId,
        title: 'agent',
        kind: 'terminal',
        worktreeId: wk,
        groupId: 'g',
        executionHostId: 'local',
        panes: leaves.map((id) => ({ id }))
      }
    ]
    states.forEach((state, i) => {
      const paneKey = `${tabId}:${leaves[i]}`
      rows.push([
        paneKey,
        { paneKey, worktreeId: wk, state, prompt: '', stateStartedAt: 1, updatedAt: 1, stateHistory: [] }
      ])
    })
  }
  const store = createTestStore()
  store.setState({ tabsByWorktree: tabsByWorktree as never, agentStatusByPaneKey: acceptedAgentStatuses(rows) })
  return store as unknown as AppStateView
}

const bot = (id: string, homeId: string, opts: { paused?: boolean } = {}): Entry =>
  ({
    kind: 'bot',
    id,
    bot: makeTestBot({ id, name: id, folderWorkspaceId: homeId, paused: opts.paused ?? false }),
    home: makeFolderWorkspace({ id: homeId, folderPath: `/bots/${id}` })
  }) as Entry

const group = (id: string, homeId: string): Entry =>
  ({ kind: 'group', id, group: { id }, home: makeFolderWorkspace({ id: homeId }) }) as unknown as Entry

const folder = (
  id: string,
  members: Entry[],
  opts: { folded?: boolean; name?: string } = {}
): FolderRow<Entry> => ({
  kind: 'folder',
  id: `folder:${id}`,
  folder: {
    id,
    name: opts.name ?? id,
    icon: 'Layers',
    folded: opts.folded ?? false,
    keys: members.map((m) => m.id)
  } as never,
  members
})

const G = (folders: string[] = []): FolderFilterState => ({
  global: true,
  folders: new Set(folders)
})

const F = (folders: string[]): FolderFilterState => ({ global: false, folders: new Set(folders) })

const shape = (rows: readonly FolderListRow[]) =>
  rows.map((row) =>
    row.kind === 'folder'
      ? `${row.id}=[${row.members.map((m) => m.id).join(',')}]${'all' in row ? `/${(row as { all: Entry[] }).all.map((m) => m.id).join(',')}` : ''}`
      : row.id
  )

/** A needs-you probe whose positive set the test changes between frames (S-DOT-7 ⑦). */
function probeWith(initial: string[]): { probe: NeedsYouProbe; set: (next: string[]) => void } {
  let yes = new Set(initial)
  return {
    probe: (members) => new Set(members.filter((m) => m.kind === 'bot' && yes.has(m.id)).map((m) => m.id)),
    set: (next) => {
      yes = new Set(next)
    }
  }
}

describe('S-DOT-7 ② / ⑤: a folder with both a working bot and a needs-you member follows the working rule', () => {
  it('is narrowed to its working bot (not kept as an empty row) and its `all` still holds every member', () => {
    const view = viewWithSessions({ 'h-w': ['working'], 'h-y': ['done'], 'h-z': ['waiting'] })
    const w = bot('w', 'h-w')
    const y = bot('y', 'h-y')
    const z = bot('z', 'h-z')
    const rows: FolderListRow[] = [folder('f-mix', [w, y, z])]
    const { probe } = probeWith(['y', 'z'])
    const out = createRowsReader(view, rows as never, G(), undefined, probe)()
    // Working rule wins (S-DOT-2): only w is shown; the row is not collapsed to a badge-only row.
    expect(shape(out)).toEqual(['folder:f-mix=[w]/w,y,z'])
    expect(out[0]?.kind === 'folder' && out[0].members.map((m) => m.id)).toEqual(['w'])
    // S-SIZE-1: `all` keeps all three so 「N 个机器人」 does not shrink.
    expect(rowMembers(out[0]!).map((m) => m.id)).toEqual(['w', 'y', 'z'])
    // And the folder is a G hit (unfolded by hitFolderIds), because it has a working bot.
    expect([...hitFolderIds(view, rows)]).toEqual(['f-mix'])
  })

  it('a folded mixed folder still narrows to its working bot and keeps `all` (not turned into a badge-only row)', () => {
    const view = viewWithSessions({ 'h-w': ['working'], 'h-y': ['done'] })
    const w = bot('w', 'h-w')
    const y = bot('y', 'h-y')
    const foldedMixed = folder('f-mix', [w, y], { folded: true })
    const { probe } = probeWith(['y'])
    const out = createRowsReader(view, [foldedMixed] as never, G(), undefined, probe)()
    expect(shape(out)).toEqual(['folder:f-mix=[w]/w,y'])
    expect(out[0]?.kind === 'folder' && out[0].folder.folded).toBe(true)
    expect(Object.is(out[0], foldedMixed)).toBe(false)
  })
})

describe('S-DOT-7 ① / ② / ④ + S-RING-3: G+F(a) coexist keeps non-F needs-you folders and never keeps the F folder', () => {
  // f-a: F(a) folder — needs you, no working bot. f-n: non-F folder — needs you only (idle).
  // f-b: working folder (hit) with an idle needs-you member. f-c: working-only folder (hit).
  const view = viewWithSessions({
    'h-a': ['done'],
    'h-n': ['done'],
    'h-bw': ['working'],
    'h-b': ['done'],
    'h-c': ['waiting'],
    'h-w': ['working']
  })
  const a = bot('a', 'h-a')
  const n = bot('n', 'h-n')
  const bw = bot('bw', 'h-bw')
  const b = bot('b', 'h-b')
  const c = bot('c', 'h-c')
  const w = bot('w', 'h-w')
  const rows: FolderListRow[] = [
    folder('f-a', [a], { folded: false }),
    folder('f-n', [n], { folded: true }),
    folder('f-b', [bw, b]),
    folder('f-c', [w, c])
  ]

  it('F(a) wins for a: a stays as an empty-member F row (S-RING-3 12-26 rewrite / S-EXIT-4) even though it needs you; n is kept by S-DOT-7; b narrows to working', () => {
    const { probe } = probeWith(['a', 'n', 'b'])
    const out = createRowsReader(view, rows as never, G(['f-a']), undefined, probe)()
    // S-DOT-7 ⑧: a follows F only → kept as an empty-member row with `all` kept; n (G rule) kept
    // as badge-only; b (G rule) narrowed to bw.
    expect(shape(out)).toEqual(['folder:f-a=[]/a', 'folder:f-n=[]/n', 'folder:f-b=[bw]/bw,b', 'folder:f-c=[w]/w,c'])
    // S-DOT-7 ④: n keeps the folded state the rows draw (folded), got no hit, never unfolded.
    const kept = out[1]!
    expect(kept.kind === 'folder' && kept.folder.folded).toBe(true)
    expect([...hitFolderIds(view, rows)].sort()).toEqual(['f-b', 'f-c'])
  })

  it('order: the kept folder keeps its original place among the G rows', () => {
    const rows2: FolderListRow[] = [
      folder('f-c', [w, c]),
      folder('f-n', [n], { folded: true }),
      folder('f-b', [bw, b]),
      folder('f-a', [a])
    ]
    const { probe } = probeWith(['n', 'a'])
    const out = createRowsReader(view, rows2 as never, G(['f-a']), undefined, probe)()
    expect(shape(out)).toEqual(['folder:f-c=[w]/w,c', 'folder:f-n=[]/n', 'folder:f-b=[bw]/bw,b', 'folder:f-a=[]/a'])
  })

  it('F(a) alone (no G): S-DOT-7 does not apply — a stays as an empty-member F row (S-EXIT-4), the others show as usual', () => {
    const { probe } = probeWith(['a', 'n', 'b'])
    const out = createRowsReader(view, rows as never, F(['f-a']), undefined, probe)()
    // a is an empty-member F row whatever the probe says; n is NOT kept by needs-you (G is off);
    // the unrelated folders are the source row objects, untouched.
    expect(shape(out)).toEqual(['folder:f-a=[]/a', 'folder:f-n=[n]', 'folder:f-b=[bw,b]', 'folder:f-c=[w,c]'])
    expect(Object.is(out[0], rows[0])).toBe(false)
    expect(Object.is(out[1], rows[1])).toBe(true)
    expect(Object.is(out[2], rows[2])).toBe(true)
    expect(Object.is(out[3], rows[3])).toBe(true)
    // F(n) is F for an idle folder: the F row stays empty (S-RING-3 / S-EXIT-4), not dropped.
    const onlyN = createRowsReader(view, rows as never, F(['f-n']), undefined, probe)()
    expect(shape(onlyN)).toEqual(['folder:f-a=[a]', 'folder:f-n=[]/n', 'folder:f-b=[bw,b]', 'folder:f-c=[w,c]'])
  })

  it('F(b) with a working bot narrows b to bw even though another member needs you; needs-you does not widen F', () => {
    const { probe } = probeWith(['b', 'bw', 'c', 'w'])
    const out = createRowsReader(view, rows as never, F(['f-b']), undefined, probe)()
    expect(shape(out)).toEqual(['folder:f-a=[a]', 'folder:f-n=[n]', 'folder:f-b=[bw]/bw,b', 'folder:f-c=[w,c]'])
  })
})

describe('S-DOT-7 ⑦: needs-you 1 → 0 → 1 round trip on one reader (frames of the same reader)', () => {
  it('kept while 1, gone the next frame at 0, back the frame after at 1, with the same narrowed shape and stable array', () => {
    const view = viewWithSessions({ 'h-x': ['done'], 'h-w': ['working'] })
    const x = bot('x', 'h-x')
    const w = bot('w', 'h-w')
    const rows: FolderListRow[] = [folder('f-x', [x], { folded: true }), folder('f-w', [w])]
    const { probe, set } = probeWith(['x'])
    const read = createRowsReader(view, rows as never, G(), undefined, probe)

    const first = read()
    // f-w's only member is working, so nothing narrows: the source row comes back as is.
    expect(shape(first)).toEqual(['folder:f-x=[]/x', 'folder:f-w=[w]'])
    expect(Object.is(first[1], rows[1])).toBe(true)
    // Same frame twice: the reader keeps its last result array (store identity stays stable).
    expect(Object.is(read(), first)).toBe(true)

    set([]) // acknowledged: needs-you count 0
    expect(shape(read())).toEqual(['folder:f-w=[w]'])
    expect(read().length).toBe(1)

    set(['x']) // needs you again (another decision arrives)
    const back = read()
    expect(shape(back)).toEqual(['folder:f-x=[]/x', 'folder:f-w=[w]'])
    // The kept row's full-members list is the source row's own members (not a copy that drifts).
    const kept = back[0]!
    expect(kept.kind === 'folder' && 'all' in kept && Object.is((kept as { all: Entry[] }).all, rows[0]!.kind === 'folder' ? rows[0]!.members : null)).toBe(true)
    // Still folded, and still not a hit.
    expect(kept.kind === 'folder' && kept.folder.folded).toBe(true)
    expect([...hitFolderIds(view, rows)]).toEqual(['f-w'])
  })

  it('cache: when needs-you clears and the folder gains a working bot, the cached empty row is not reused', () => {
    // Reader cache keyed on the members list (sameMembers) must switch between [] and [w].
    const view = viewWithSessions({ 'h-a': ['done'], 'h-w': ['working'] })
    const a = bot('a', 'h-a')
    const w = bot('w', 'h-w')
    const rows: FolderListRow[] = [folder('f-a', [a], { folded: true })]
    const { probe } = probeWith(['a'])
    const read = createRowsReader(view, rows as never, G(), undefined, probe)
    expect(shape(read())).toEqual(['folder:f-a=[]/a'])
    // The same row object now has a working bot (a fresh row object from the list store).
    const rows2: FolderListRow[] = [folder('f-a', [a, w], { folded: true })]
    const read2 = createRowsReader(view, rows2 as never, G(), undefined, probe)
    expect(shape(read2())).toEqual(['folder:f-a=[w]/a,w'])
  })
})

describe('S-DOT-7 ⑥: groups and loose rows never take the keep rule', () => {
  it('a folder holding only a group entry is dropped under G under the production probe (needsYouProbe keeps bots only)', () => {
    const view = viewWithSessions({ 'h-g': ['done'] })
    const g = group('g1', 'h-g')
    const rows: FolderListRow[] = [folder('f-g', [g])]
    // The real builder: everything would count as needs-you (count 1), yet a group is never a bot entry.
    const probe = needsYouProbe(new Set<string>(), () => 1)
    expect(createRowsReader(view, rows as never, G(), undefined, probe)()).toEqual([])
  })

  it('a loose needs-you bot stays hidden under G (only loose working bots stay)', () => {
    const view = viewWithSessions({ 'h-l': ['done'], 'h-k': ['working'] })
    const l = bot('l', 'h-l')
    const k = bot('k', 'h-k')
    const { probe } = probeWith(['l'])
    expect(shape(createRowsReader(view, [l, k] as never, G(), undefined, probe)())).toEqual(['k'])
  })

  it('a group member inside a folder does not keep the folder when no bot member needs you', () => {
    const view = viewWithSessions({ 'h-g': ['done'], 'h-b': ['done'] })
    const g = group('g1', 'h-g')
    const b = bot('b', 'h-b')
    const rows: FolderListRow[] = [folder('f-gb', [g, b])]
    // Probe names g1 only — g1 is not a bot, so nothing counts.
    const { probe } = probeWith(['g1'])
    expect(createRowsReader(view, rows as never, G(), undefined, probe)()).toEqual([])
    // With the bot b named, the folder is kept.
    const withBot = probeWith(['b'])
    expect(shape(createRowsReader(view, rows as never, G(), undefined, withBot.probe)())).toEqual(['folder:f-gb=[]/g1,b'])
  })
})

describe('needsYouProbe: same-source shape as the folder badge (paused bots and groups skipped)', () => {
  it('names only unpaused bots whose count is > 0, keyed by entry id', () => {
    const view = viewWithSessions({ 'h-a': ['done'] })
    const a = bot('a', 'h-a')
    const p = bot('p', 'h-a', { paused: true })
    const g = group('g1', 'h-a')
    const probe: NeedsYouProbe = (members) => new Set(members.filter((m) => m.kind === 'bot' && !m.bot.paused && m.id === 'a').map((m) => m.id))
    expect([...probe([a, p, g])]).toEqual(['a'])
    // The exported builder keeps that contract: a count function returning >0 for the paused bot too,
    // the builder still leaves the paused bot out (it is not a running bot's badge input).
    const build = needsYouProbe(new Set<string>(), () => 1)
    expect([...build([a, p, g])]).toEqual(['a'])
    const none = needsYouProbe(new Set<string>(), () => 0)
    expect(none([a]).size).toBe(0)
    expect(createRowsReader(view, [folder('f-a', [a])] as never, G(), undefined, none)()).toEqual([])
  })
})

describe('S-DOT-7 ④ / ⑧ invariants and the unfiltered path', () => {
  it('NO_FILTER returns the source rows as-is even with a probe that would keep everything', () => {
    const view = viewWithSessions({ 'h-a': ['done'] })
    const a = bot('a', 'h-a')
    const rows = [folder('f-a', [a])] as unknown as FolderListRow[]
    const probe: NeedsYouProbe = (members) => new Set(members.map((m) => m.id))
    const out = createRowsReader(view, rows, NO_FILTER, undefined, probe)()
    expect(Object.is(out, rows)).toBe(true)
  })

  it('a kept row never makes the folder a working hit and keeps workingBotIds at 0 over rowMembers', () => {
    const view = viewWithSessions({ 'h-a': ['done'], 'h-b': ['waiting'] })
    const a = bot('a', 'h-a')
    const b = bot('b', 'h-b')
    const rows: FolderListRow[] = [folder('f-a', [a]), folder('f-b', [b], { folded: true })]
    const { probe } = probeWith(['a'])
    const out = createRowsReader(view, rows as never, G(), undefined, probe)()
    expect(shape(out)).toEqual(['folder:f-a=[]/a'])
    for (const row of out) {
      expect(workingBotIds(view, rowMembers(row)).size).toBe(0)
    }
    expect(hitFolderIds(view, out).size).toBe(0)
  })
})
