import { describe, expect, it } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AppStateView } from '@/store/retained-views/app-state-view'
import type { AppState } from '@/store/types'
import type { AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import type { FolderRow } from './folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import {
  NO_FILTER,
  createRowsReader,
  hitFolderIds,
  rowMembers,
  sessionFoldKeys,
  workingBotIds,
  type FolderFilterState,
  type FolderListRow
} from './folder-filter-state'

const leaf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** A real AppStateView (the app's own projection/store) with one terminal tab per home and the given
 *  status rows. Session `i` of home `h` lives on tab `tab-<h>` at leaf i. */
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
        {
          paneKey,
          worktreeId: wk,
          state,
          prompt: '',
          stateStartedAt: 1,
          updatedAt: 1,
          stateHistory: []
        }
      ])
    })
  }
  const store = createTestStore()
  store.setState({
    tabsByWorktree: tabsByWorktree as AppState['tabsByWorktree'],
    agentStatusByPaneKey: acceptedAgentStatuses(rows)
  })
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
  },
  members
})

const filter = (global: boolean, folders: string[] = []): FolderFilterState => ({
  global,
  folders: new Set(folders)
})

const allOf = (row: unknown): Entry[] => {
  if (typeof row !== 'object' || row === null || !('all' in row)) {
    throw new Error('expected a narrowed folder row with `all`')
  }
  return (row as { all: Entry[] }).all
}

const names = (rows: readonly { kind: string; id: string; members?: Entry[] }[]) =>
  rows.map((row) => (row.kind === 'folder' ? `[${row.id}:${(row.members ?? []).map((m) => m.id).join(',')}]` : row.id))

describe('workingBotIds', () => {
  it('counts only bots with a working row, once per bot, and never paused bots or groups', () => {
    const view = viewWithSessions({
      'h-a': ['working', 'working'], // A has two working sessions: still one bot
      'h-b': ['done'],
      'h-p': ['working'], // paused bot: never counts
      'h-g': ['working'], // group: not a bot entry
      'h-idle': ['waiting']
    })
    const members = [bot('A', 'h-a'), bot('B', 'h-b'), bot('P', 'h-p', { paused: true }), group('G', 'h-g'), bot('I', 'h-idle')]
    expect([...workingBotIds(view, members)]).toEqual(['A'])
  })

  it('an idle-only home has no working bot even though its status row exists', () => {
    const view = viewWithSessions({ 'h-b': ['done', 'waiting', 'blocked'] })
    expect(workingBotIds(view, [bot('B', 'h-b')]).size).toBe(0)
  })
})

describe('workingBotIds — restoredUnconfirmed rows (CR4-1 same rule as useFolderRunning)', () => {
  /** Same store shape as viewWithSessions, one row per {state, restoredUnconfirmed}. */
  function viewWithFlags(sessions: Record<string, { state: AgentStatusState; restored?: boolean }[]>): AppStateView {
    const tabsByWorktree: Record<string, unknown[]> = {}
    const rows: [string, AgentStatusEntry][] = []
    let n = 0
    for (const [homeId, list] of Object.entries(sessions)) {
      const wk = folderWorkspaceKey(homeId)
      const tabId = `tab-${homeId}`
      const leaves = list.map(() => leaf(++n))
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
      list.forEach(({ state, restored }, i) => {
        const paneKey = `${tabId}:${leaves[i]}`
        rows.push([
          paneKey,
          {
            paneKey,
            worktreeId: wk,
            state,
            prompt: '',
            stateStartedAt: 1,
            updatedAt: 1,
            stateHistory: [],
            ...(restored ? { restoredUnconfirmed: true } : {})
          }
        ])
      })
    }
    const store = createTestStore()
    store.setState({
      tabsByWorktree: tabsByWorktree as AppState['tabsByWorktree'],
      agentStatusByPaneKey: acceptedAgentStatuses(rows)
    })
    return store as unknown as AppStateView
  }

  it('a restoredUnconfirmed working row is not a working hit under the filter', () => {
    const view = viewWithFlags({ 'h-r': [{ state: 'working', restored: true }] })
    expect(workingBotIds(view, [bot('R', 'h-r')]).size).toBe(0)
  })

  it('counter-case: a confirmed working row on the same home is a hit; a mixed home keeps the confirmed one', () => {
    const view = viewWithFlags({
      'h-c': [{ state: 'working' }],
      'h-m': [{ state: 'working', restored: true }, { state: 'working' }]
    })
    expect([...workingBotIds(view, [bot('C', 'h-c'), bot('M', 'h-m')])]).toEqual(['C', 'M'])
  })
})

describe('hitFolderIds', () => {
  it('names every folder that holds a working bot, and only those', () => {
    const view = viewWithSessions({ 'h-a': ['working'], 'h-b': ['done'], 'h-p': ['working'] })
    const rows = [
      folder('f-a', [bot('A', 'h-a'), bot('B', 'h-b')], { folded: true }),
      folder('f-b', [bot('B', 'h-b')]),
      folder('f-p', [bot('P', 'h-p', { paused: true })])
    ]
    expect([...hitFolderIds(view, rows)]).toEqual(['f-a'])
  })

  it('a working bot outside every folder does not create a hit', () => {
    const view = viewWithSessions({ 'h-loose': ['working'], 'h-b': ['done'] })
    const rows = [bot('L', 'h-loose'), folder('f-b', [bot('B', 'h-b')])]
    expect(hitFolderIds(view, rows).size).toBe(0)
  })
})

describe('rowMembers / sessionFoldKeys', () => {
  const a = bot('A', 'h-a')
  const b = bot('B', 'h-b')
  const narrowed = { ...folder('f-a', [a]), all: [a, b] } as FolderRow<Entry>

  it('rowMembers reads `all` on a narrowed row and members on a plain folder; a bot row reads itself', () => {
    expect(rowMembers(narrowed).map((m) => m.id)).toEqual(['A', 'B'])
    expect(rowMembers(folder('f-a', [a])).map((m) => m.id)).toEqual(['A'])
    expect(rowMembers(a).map((m) => m.id)).toEqual(['A'])
  })

  it('sessionFoldKeys covers every bot under each row, narrowed rows through `all`, once per home', () => {
    const rows = [narrowed, bot('C', 'h-a'), folder('f-b', [b])]
    expect(sessionFoldKeys(rows).sort()).toEqual(
      [getLineageGroupKey(folderWorkspaceKey('h-a')), getLineageGroupKey(folderWorkspaceKey('h-b'))].sort()
    )
    // The narrowed row's `all` member B must be present even though its visible members are only A.
    expect(sessionFoldKeys([narrowed])).toContain(getLineageGroupKey(folderWorkspaceKey('h-b')))
  })
})

describe('createRowsReader', () => {
  it('returns the very same rows array when nothing is filtered', () => {
    const view = viewWithSessions({ 'h-a': ['working'] })
    const rows = [folder('f-a', [bot('A', 'h-a')])]
    const read = createRowsReader(view, rows, NO_FILTER)
    expect(Object.is(read(), rows)).toBe(true)
  })

  it('G: drops folders without a working bot, narrows hits to working bots but keeps `all`, keeps folded folders, keeps ungrouped working bots and hides ungrouped idle ones', () => {
    const view = viewWithSessions({
      'h-a1': ['working'],
      'h-a2': ['done'],
      'h-b1': ['done'],
      'h-c1': ['working'],
      'h-lw': ['working'],
      'h-li': ['done']
    })
    const a1 = bot('a1', 'h-a1')
    const a2 = bot('a2', 'h-a2')
    const b1 = bot('b1', 'h-b1')
    const c1 = bot('c1', 'h-c1')
    const lw = bot('lw', 'h-lw') // ungrouped, working
    const li = bot('li', 'h-li') // ungrouped, idle
    const rows: FolderListRow[] = [
      folder('f-a', [a1, a2]),
      folder('f-b', [b1]), // no working bot: dropped whole
      folder('f-c', [c1], { folded: true }), // folded with a hit: kept as is
      lw,
      li
    ]
    const read = createRowsReader(view, rows, filter(true))
    const out = read()
    expect(names(out)).toEqual(['[folder:f-a:a1]', '[folder:f-c:c1]', 'lw'])
    const narrowed = out[0]
    expect(narrowed?.kind === 'folder' && narrowed.members.map((m) => m.id)).toEqual(['a1'])
    expect(allOf(narrowed).map((m) => m.id)).toEqual(['a1', 'a2'])
    // the folded hit folder is the original row object, not a narrowed copy
    expect(Object.is(out[1], rows[2])).toBe(true)
  })

  it('F(a): narrows only a, folded rows included; a without a hit stays as an empty-member row whether folded or open; other folders and ungrouped entries are untouched', () => {
    const view = viewWithSessions({
      'h-a1': ['working'],
      'h-a2': ['done'],
      'h-b1': ['working'],
      'h-b2': ['working'],
      'h-e1': ['done'],
      'h-l': ['working']
    })
    const a1 = bot('a1', 'h-a1')
    const a2 = bot('a2', 'h-a2')
    const b1 = bot('b1', 'h-b1')
    const b2 = bot('b2', 'h-b2')
    const e1 = bot('e1', 'h-e1')
    const l = bot('l', 'h-l')
    const foldedA = folder('f-a', [a1, a2], { folded: true })
    const rows: FolderListRow[] = [
      folder('f-a', [a1, a2]),
      foldedA,
      folder('f-b', [b1, b2]),
      folder('f-e', [e1]),
      l
    ]
    const read = createRowsReader(view, rows, filter(false, ['f-a']))
    const out = read()
    // S-RING-3: every F(a) row narrows to its working bots, folded included; f-b and f-e stay;
    // ungrouped entry stays.
    expect(names(out)).toEqual(['[folder:f-a:a1]', '[folder:f-a:a1]', '[folder:f-b:b1,b2]', '[folder:f-e:e1]', 'l'])
    // the folded row is a narrowed copy, not the source row, and keeps its full members in `all`
    expect(Object.is(out[1], foldedA)).toBe(false)
    expect(Object.is(out[2], rows[2])).toBe(true)
    expect(allOf(out[0]).map((m) => m.id)).toEqual(['a1', 'a2'])
    expect(allOf(out[1]).map((m) => m.id)).toEqual(['a1', 'a2'])
  })

  it('S-RING-3 rewrite / S-EXIT-4: F(a) folder with no working bot stays as an empty-member row with `all` kept', () => {
    const view = viewWithSessions({ 'h-a1': ['done'], 'h-b1': ['working'] })
    const a1 = bot('a1', 'h-a1')
    const b1 = bot('b1', 'h-b1')
    const rows = [folder('f-a', [a1]), folder('f-b', [b1])]
    const read = createRowsReader(view, rows, filter(false, ['f-a']))
    const out = read()
    expect(names(out)).toEqual(['[folder:f-a:]', '[folder:f-b:b1]'])
    expect(Object.is(out[0], rows[0]), 'kept row is a narrowed copy, not the source row').toBe(false)
    expect(allOf(out[0]).map((m) => m.id), '`all` keeps every member (size does not shrink)').toEqual(['a1'])
    expect(Object.is(out[1], rows[1])).toBe(true)
  })

  it('G + F(a): a follows F and every other folder follows G', () => {
    const view = viewWithSessions({
      'h-a1': ['working'],
      'h-a2': ['done'],
      'h-b1': ['working'],
      'h-b2': ['done'],
      'h-c1': ['done'],
      'h-a-fold': ['working'],
      'h-a-fold2': ['done']
    })
    const a1 = bot('a1', 'h-a1')
    const a2 = bot('a2', 'h-a2')
    const b1 = bot('b1', 'h-b1')
    const b2 = bot('b2', 'h-b2')
    const c1 = bot('c1', 'h-c1')
    const af1 = bot('af1', 'h-a-fold')
    const af2 = bot('af2', 'h-a-fold2')
    const rows = [
      folder('f-a', [a1, a2]),
      folder('f-a-fold', [af1, af2], { folded: true }),
      folder('f-b', [b1, b2]),
      folder('f-c', [c1])
    ]
    const read = createRowsReader(view, rows, filter(true, ['f-a']))
    // f-a under F: narrowed to a1 (would be same under G here). f-a-fold is not F: follows G, narrowed to af1
    // even though it is folded. f-b under G: narrowed to b1. f-c under G: no hit, dropped.
    expect(names(read())).toEqual([
      '[folder:f-a:a1]',
      '[folder:f-a-fold:af1]',
      '[folder:f-b:b1]'
    ])
  })

  it('G + F(a): a folded row follows F and narrows, and a with no hit stays while other G folders drop', () => {
    const view = viewWithSessions({ 'h-a1': ['done'], 'h-a2': ['working'], 'h-b1': ['working'] })
    const a1 = bot('a1', 'h-a1')
    const a2 = bot('a2', 'h-a2')
    const b1 = bot('b1', 'h-b1')
    const rows = [folder('f-a', [a1, a2], { folded: true }), folder('f-b', [b1], { folded: true })]
    const read = createRowsReader(view, rows, filter(true, ['f-a']))
    // f-a is F and folded: narrowed to a2 with `all` kept. f-b is G and folded with a hit: narrowed to b1.
    // a folded G folder with no hit is dropped (S-DOT-2) — see the dedicated case below.
    const out = read()
    expect(names(out)).toEqual(['[folder:f-a:a2]', '[folder:f-b:b1]'])
    expect(Object.is(out[0], rows[0])).toBe(false)
    expect(allOf(out[0]).map((m) => m.id)).toEqual(['a1', 'a2'])
    // f-b's only member is working, so nothing narrows: the source row itself comes back.
    expect(Object.is(out[1], rows[1])).toBe(true)
  })

  it('G: a folded row with a hit narrows to its working bots and keeps `all`', () => {
    // S-DOT-2: every folder with a hit is unfolded/listed; members only show working bots.
    // Counter-case to test below (the old `if (byFolder && row.folded) push as is` branch would let a2 through).
    const view = viewWithSessions({ 'h-f1': ['working'], 'h-f2': ['done'] })
    const f1 = bot('f1', 'h-f1')
    const f2 = bot('f2', 'h-f2')
    const rows = [folder('f-fold', [f1, f2], { folded: true })]
    const out = createRowsReader(view, rows, filter(true))()
    expect(names(out)).toEqual(['[folder:f-fold:f1]'])
    expect(Object.is(out[0], rows[0])).toBe(false)
    expect(allOf(out[0]).map((m) => m.id)).toEqual(['f1', 'f2'])
  })

  it('G: a folded row with no hit is dropped whole', () => {
    // S-DOT-2: a folded folder with no working bot must not stay in the list (rows show only hits under G).
    const view = viewWithSessions({ 'h-f1': ['working'], 'h-g1': ['done'], 'h-g2': ['waiting'] })
    const f1 = bot('f1', 'h-f1')
    const g1 = bot('g1', 'h-g1')
    const g2 = bot('g2', 'h-g2')
    const rows: FolderRow<Entry>[] = [folder('f-hit', [f1], { folded: true }), folder('f-miss', [g1, g2], { folded: true })]
    const out = createRowsReader(view, rows, filter(true))()
    expect(names(out)).toEqual(['[folder:f-hit:f1]'])
    expect(Object.is(out[0], rows[0])).toBe(true)
  })

  it('S-RING-3 rewrite / S-EXIT-4: a folded a with no hit stays as an empty-member narrowed copy', () => {
    // S-RING-3 (12-26): under F(a) a folder with no hit in a stays listed, folded or open, so its
    // pressed 0 spinner badge is still there to click.
    const view = viewWithSessions({ 'h-a1': ['done'], 'h-b1': ['working'] })
    const a1 = bot('a1', 'h-a1')
    const b1 = bot('b1', 'h-b1')
    const rows: FolderRow<Entry>[] = [folder('f-a', [a1], { folded: true }), folder('f-b', [b1], { folded: true })]
    const out = createRowsReader(view, rows, filter(false, ['f-a']))()
    expect(names(out)).toEqual(['[folder:f-a:]', '[folder:f-b:b1]'])
    expect(Object.is(out[0], rows[0])).toBe(false)
    expect(allOf(out[0]).map((m) => m.id)).toEqual(['a1'])
    expect(Object.is(out[1], rows[1])).toBe(true)
  })

  it('cache regression (B2): the same source row and the same reader re-narrow when the working bot changes', () => {
    const a = bot('A', 'h-a')
    const b = bot('B', 'h-b')
    const wkA = folderWorkspaceKey('h-a')
    const wkB = folderWorkspaceKey('h-b')
    const tab = (home: string) => ({
      id: `tab-${home}`,
      title: home,
      kind: 'terminal',
      worktreeId: folderWorkspaceKey(home),
      groupId: 'g',
      executionHostId: 'local',
      panes: [{ id: leaf(1) }]
    })
    const row = (home: string, state: AgentStatusState): [string, AgentStatusEntry] => {
      const paneKey = `tab-${home}:${leaf(1)}`
      return [paneKey, { paneKey, worktreeId: folderWorkspaceKey(home), state, prompt: '', stateStartedAt: 1, updatedAt: 1, stateHistory: [] }]
    }
    const tabsByWorktree: Record<string, unknown[]> = { [wkA]: [tab('h-a')], [wkB]: [tab('h-b')] }
    const store = createTestStore()
    store.setState({
      tabsByWorktree: tabsByWorktree as AppState['tabsByWorktree'],
      agentStatusByPaneKey: acceptedAgentStatuses([row('h-a', 'working'), row('h-b', 'done')])
    })
    const rows = [folder('f-x', [a, b])]
    const read = createRowsReader(store as unknown as AppStateView, rows, filter(true))
    expect(names(read())).toEqual(['[folder:f-x:A]'])
    // B becomes working and A stops; the rows array, the source row object and the reader stay the same.
    store.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([row('h-a', 'done'), row('h-b', 'working')])
    })
    expect(names(read())).toEqual(['[folder:f-x:B]'])
  })
})
