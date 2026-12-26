import { afterEach, describe, expect, it, vi } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AppStateView } from '@/store/retained-views/app-state-view'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry, AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { botRefKey } from '@/lib/bot-hosts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { BotFolder, FolderRow } from './folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import { botNeedsYouCount } from './bot-needs-you-read'
import {
  createRowsReader,
  hitFolderIds,
  needsYouProbe,
  rowMembers,
  workingBotIds,
  type FolderFilterState,
  type FolderListRow,
  type NeedsYouProbe
} from './folder-filter-state'

// The host feed a moved home is read from: one mutable snapshot the test swaps between frames.
const feedState = vi.hoisted(() => ({
  snapshot: new Map<string, unknown>() as Map<string, unknown>,
  activated: 0,
  listeners: new Set<() => void>()
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => ({
    getSnapshot: () => feedState.snapshot,
    activate: () => {
      feedState.activated += 1
      return () => {}
    },
    subscribe: (listener: () => void) => {
      feedState.listeners.add(listener)
      return () => feedState.listeners.delete(listener)
    }
  })
}))

const leaf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const viewWithSessions = (sessions: Record<string, AgentStatusState[]>): AppStateView => {
  const tabsByWorktree: Record<string, unknown[]> = {}
  const rows: [string, AgentStatusEntry][] = []
  let n = 0
  for (const [homeId, states] of Object.entries(sessions)) {
    const wk = folderWorkspaceKey(homeId)
    const tabId = `tab-${homeId}`
    const leaves = states.map(() => leaf(++n))
    tabsByWorktree[wk] = [
      { id: tabId, title: 'agent', kind: 'terminal', worktreeId: wk, groupId: 'g', executionHostId: 'local', panes: leaves.map((id) => ({ id })) }
    ]
    states.forEach((state, i) => {
      const paneKey = `${tabId}:${leaves[i]}`
      rows.push([paneKey, { paneKey, worktreeId: wk, state, prompt: '', stateStartedAt: 1, updatedAt: 1, stateHistory: [] }])
    })
  }
  const store = createTestStore()
  // tabsByWorktree 的 Tab 形状只用到 worktreeId/panes；setState 的 state 参数是可写 patch，无需强转
  store.setState({ tabsByWorktree: tabsByWorktree as AppState['tabsByWorktree'], agentStatusByPaneKey: acceptedAgentStatuses(rows) })
  return store as unknown as AppStateView
}

const bot = (id: string, homeId: string, opts: { paused?: boolean } = {}): Entry =>
  ({
    kind: 'bot',
    id,
    bot: makeTestBot({ id, name: id, folderWorkspaceId: homeId, paused: opts.paused ?? false }),
    home: makeFolderWorkspace({ id: homeId, folderPath: `/bots/${id}` })
  }) as Entry

const folder = (id: string, members: Entry[], opts: { folded?: boolean } = {}): FolderRow<Entry> => {
  const folder: BotFolder = {
    id,
    name: id,
    icon: 'Layers',
    folded: opts.folded ?? false,
    keys: members.map((m) => m.id)
  }
  return { kind: 'folder', id: `folder:${id}`, folder, members }
}

const filter = (global: boolean, folders: string[] = []): FolderFilterState => ({
  global,
  folders: new Set(folders)
})

const names = (rows: readonly FolderListRow[]) =>
  rows.map((row) => (row.kind === 'folder' ? `[${row.id}:${row.members.map((m) => m.id).join(',')}]` : row.id))

/** A needs-you probe whose answer the test can change between frames (S-DOT-7 ⑦). */
function mutableProbe(ids: string[]): { probe: NeedsYouProbe; set: (next: string[]) => void } {
  let now = ids
  return {
    probe: (members) => new Set(members.filter((m) => now.includes(m.id)).map((m) => m.id)),
    set: (next) => {
      now = next
    }
  }
}

afterEach(() => {
  feedState.snapshot = new Map()
  feedState.activated = 0
  feedState.listeners.clear()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
})

describe('S-DOT-7: G keeps a folder with a needs-you badge and no working bot', () => {
  it('① keeps it in place and narrows it to no member rows, ② `all` keeps every member so size does not shrink', () => {
    const view = viewWithSessions({ 'h-a': ['done'], 'h-b': ['working'], 'h-c': ['waiting'] })
    const a = bot('a', 'h-a')
    const b = bot('b', 'h-b')
    const c = bot('c', 'h-c')
    const rows: FolderListRow[] = [folder('f-a', [a]), folder('f-b', [b]), folder('f-c', [c])]
    const { probe } = mutableProbe(['a']) // f-a needs you but has no working bot
    const out = createRowsReader(view, rows, filter(true), undefined, probe)()
    expect(names(out)).toEqual(['[folder:f-a:]', '[folder:f-b:b]'])
    const kept = out[0]!
    expect(kept.kind).toBe('folder')
    if (kept.kind !== 'folder') {
      throw new Error('expected folder')
    }
    expect(kept.members).toEqual([])
    // The badge's own input (`rowMembers` -> `useFolderAttention`) still sees a and its full count.
    expect(rowMembers(kept).map((m) => m.id)).toEqual(['a'])
    expect(workingBotIds(view, rowMembers(kept)).size).toBe(0)
  })

  it('④ keeps the folded state the rows draw: folded stays folded, open stays open (no unfold for needs-you alone)', () => {
    const view = viewWithSessions({ 'h-a': ['done'] })
    const a = bot('a', 'h-a')
    const foldedRow = folder('f-fold', [a], { folded: true })
    const openRow = folder('f-open', [a])
    const { probe } = mutableProbe(['a'])
    const out = createRowsReader(view, [foldedRow, openRow], filter(true), undefined, probe)()
    expect(out.map((row) => (row.kind === 'folder' ? row.folder.folded : null))).toEqual([true, false])
    // hitFolderIds stays working-only: neither folder is unfolded/replayed by G (④).
    expect(hitFolderIds(view, out).size).toBe(0)
  })

  it('⑥ an ungrouped needs-you bot is not kept under G; only working loose bots stay', () => {
    const view = viewWithSessions({ 'h-l': ['done'], 'h-w': ['working'] })
    const l = bot('l', 'h-l')
    const w = bot('w', 'h-w')
    const { probe } = mutableProbe(['l'])
    const out = createRowsReader(view, [l, w], filter(true), undefined, probe)()
    expect(names(out)).toEqual(['w'])
  })

  it('⑦ the row disappears on the next frame once needs-you goes back to zero', () => {
    const view = viewWithSessions({ 'h-a': ['done'] })
    const a = bot('a', 'h-a')
    const rows: FolderListRow[] = [folder('f-a', [a])]
    const { probe, set } = mutableProbe(['a'])
    const read = createRowsReader(view, rows, filter(true), undefined, probe)
    expect(names(read())).toEqual(['[folder:f-a:]'])
    set([])
    expect(names(read())).toEqual([])
    // reappears when the badge comes back
    set(['a'])
    expect(names(read())).toEqual(['[folder:f-a:]'])
  })

  it('⑧ F(a) does not apply the needs-you keep rule: a with no working bot stays as an empty-member F row (S-EXIT-4), folded or open', () => {
    const view = viewWithSessions({ 'h-a': ['done'], 'h-b': ['working'] })
    const a = bot('a', 'h-a')
    const b = bot('b', 'h-b')
    const { probe } = mutableProbe(['a'])
    const rows: FolderListRow[] = [folder('f-a', [a], { folded: true }), folder('f-b', [b])]
    // F(a) alone: a kept empty by the F rule (not by the probe); f-b as usual.
    expect(names(createRowsReader(view, rows, filter(false, ['f-a']), undefined, probe)())).toEqual([
      '[folder:f-a:]',
      '[folder:f-b:b]'
    ])
    // G + F(a): a follows F (kept empty); f-b follows G and has a working bot, so it stays.
    expect(names(createRowsReader(view, rows, filter(true, ['f-a']), undefined, probe)())).toEqual([
      '[folder:f-a:]',
      '[folder:f-b:b]'
    ])
  })

  it('G + F(a): the G-rule folder is kept by needs-you, the F(a) folder is kept empty by F (never by the probe)', () => {
    const view = viewWithSessions({ 'h-a': ['done'], 'h-b': ['done'] })
    const a = bot('a', 'h-a')
    const b = bot('b', 'h-b')
    const rows: FolderListRow[] = [folder('f-a', [a]), folder('f-b', [b])]
    const { probe } = mutableProbe(['a', 'b'])
    expect(names(createRowsReader(view, rows, filter(true, ['f-a']), undefined, probe)())).toEqual([
      '[folder:f-a:]',
      '[folder:f-b:]'
    ])
  })

  it('a paused needs-you bot does not keep its folder — the real needsYouProbe skips paused bots even with a permission key', () => {
    const view = viewWithSessions({ 'h-a': ['done'] })
    const a = bot('a', 'h-a', { paused: true })
    if (a.kind !== 'bot') {
      throw new Error('expected bot')
    }
    // The bot holds a permission prompt (count would be 1 for an unpaused bot); only the paused skip can drop it.
    const probe = needsYouProbe(new Set([botRefKey(a.bot)]), botNeedsYouCount)
    expect(createRowsReader(view, [folder('f-a', [a])], filter(true), undefined, probe)()).toEqual([])
    // paired with the counter-case: the same probe keeps an unpaused bot with that key in the same folder shape.
    const running = bot('b', 'h-b')
    if (running.kind !== 'bot') {
      throw new Error('expected bot')
    }
    const probeRunning = needsYouProbe(new Set([botRefKey(running.bot)]), botNeedsYouCount)
    const view2 = viewWithSessions({ 'h-b': ['done'] })
    expect(names(createRowsReader(view2, [folder('f-b', [running])], filter(true), undefined, probeRunning)())).toEqual([
      '[folder:f-b:]'
    ])
  })

  it('the same-source probe (botNeedsYouCount + permissions) keeps a folder whose bot holds a permission prompt', () => {
    const view = viewWithSessions({ 'h-a': ['done'] })
    const a = bot('a', 'h-a')
    const rows: FolderListRow[] = [folder('f-a', [a])]
    // The badge counts a permission prompt as needs-you; the reader sees the same key.
    if (a.kind !== 'bot') {
      throw new Error('expected bot')
    }
    const probe = needsYouProbe(new Set([botRefKey(a.bot)]), botNeedsYouCount)
    expect(names(createRowsReader(view, rows, filter(true), undefined, probe)())).toEqual(['[folder:f-a:]'])
    const none = needsYouProbe(new Set<string>(), botNeedsYouCount)
    expect(createRowsReader(view, rows, filter(true), undefined, none)()).toEqual([])
  })
})

describe('S-DOT-7 ③: pinned needs-you bot is excluded from the G needs-you keep rule', () => {
  // A pinned bot shows its question badge on the Pinned row, not on the folder row
  // (BotFolderRow's `asking` excludes pinned.own), so it must not keep the folder under G either.
  const setup = () => {
    const a = bot('pinned-a', 'h-a')
    const b = bot('plain-b', 'h-b')
    if (a.kind !== 'bot' || b.kind !== 'bot') {
      throw new Error('expected bots')
    }
    const view = viewWithSessions({ 'h-a': ['done'], 'h-b': ['done'] })
    return { a, b, view }
  }

  it('positive: the only needs-you member is pinned (pinnedOwn has it) => folder is dropped under G', () => {
    const { a, view } = setup()
    const probe = needsYouProbe(new Set([botRefKey(a.bot)]), botNeedsYouCount, new Set([a.id]))
    const out = createRowsReader(view, [folder('f-a', [a])], filter(true), undefined, probe)()
    expect(out).toEqual([])
  })

  it('counter-case: same probe, empty pinnedOwn => folder is kept (narrowed to no member rows)', () => {
    const { a, view } = setup()
    const probe = needsYouProbe(new Set([botRefKey(a.bot)]), botNeedsYouCount, new Set<string>())
    const out = createRowsReader(view, [folder('f-a', [a])], filter(true), undefined, probe)()
    expect(names(out)).toEqual(['[folder:f-a:]'])
    const kept = out[0]!
    if (kept.kind !== 'folder') {
      throw new Error('expected folder')
    }
    expect(kept.members).toEqual([])
  })

  it('mixed: a pinned needs-you bot + an unpinned needs-you bot => folder stays (the unpinned one counts)', () => {
    const { a, b, view } = setup()
    const probe = needsYouProbe(
      new Set([botRefKey(a.bot), botRefKey(b.bot)]),
      botNeedsYouCount,
      new Set([a.id])
    )
    const out = createRowsReader(view, [folder('f-mix', [a, b])], filter(true), undefined, probe)()
    expect(names(out)).toEqual(['[folder:f-mix:]'])
    const kept = out[0]!
    if (kept.kind !== 'folder') {
      throw new Error('expected folder')
    }
    // The kept row is the S-DOT-7 badge-only shape: members narrowed to [], `all` still knows both.
    expect(kept.members).toEqual([])
    expect(rowMembers(kept).map((m) => m.id)).toEqual(['pinned-a', 'plain-b'])
  })

  it('counter-case: a pinnedOwn entry that is not a bot (e.g. a folder id) does not exclude the bot', () => {
    const { a, view } = setup()
    const probe = needsYouProbe(new Set([botRefKey(a.bot)]), botNeedsYouCount, new Set(['folder:f-a']))
    const out = createRowsReader(view, [folder('f-a', [a])], filter(true), undefined, probe)()
    expect(names(out)).toEqual(['[folder:f-a:]'])
  })
})

describe('WB-2: a home owned by another window is judged from the host feed', () => {
  const movedSummary = (workspaceId: string, status: 'working' | 'idle'): [string, AgentSessionStatusSummary] => {
    const sessionId = 'sess-moved-1'
    return [
      sessionId,
      {
        sessionId,
        workspaceId,
        agent: 'claude',
        status,
        latestPrompt: '',
        updatedAt: 1
      } as AgentSessionStatusSummary
    ]
  }

  it('feed working row => the bot counts as working: G keeps the folder, hitFolderIds names it', () => {
    const homeId = 'h-moved'
    const homeKey = folderWorkspaceKey(homeId)
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, homeKey)]: 'win-2' }
    })
    feedState.snapshot = new Map([movedSummary(homeKey, 'working')])
    const view = viewWithSessions({}) // this window keeps no rows for a moved home
    const m = bot('m', homeId)
    const rows: FolderListRow[] = [folder('f-m', [m])]
    expect([...workingBotIds(view, [m])]).toEqual(['m'])
    expect(names(createRowsReader(view, rows, filter(true))())).toEqual(['[folder:f-m:m]'])
    expect([...hitFolderIds(view, rows)]).toEqual(['f-m'])
  })

  it('feed idle row => the bot is not working: G drops the folder without a needs-you badge', () => {
    const homeId = 'h-moved'
    const homeKey = folderWorkspaceKey(homeId)
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, homeKey)]: 'win-2' }
    })
    feedState.snapshot = new Map([movedSummary(homeKey, 'idle')])
    const view = viewWithSessions({})
    const m = bot('m', homeId)
    const rows: FolderListRow[] = [folder('f-m', [m])]
    expect(workingBotIds(view, [m]).size).toBe(0)
    expect(createRowsReader(view, rows, filter(true))()).toEqual([])
  })
})
