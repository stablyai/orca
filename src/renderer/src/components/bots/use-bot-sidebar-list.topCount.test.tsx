// @vitest-environment happy-dom
// CR4-3 integration point: useBotSidebarList's `topCount` is the pinned boundary measured on the
// FILTERED rows (`visibleTopCount(visibleRows, pinned?.topIds)`), not the unfiltered pinned block.
// A pinned idle bot is dropped by G, so the gap before the loose rows must shrink with it. The
// old `pinned?.topCount ?? 0` would keep reporting the unfiltered count and this test would fail.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { botSidebarEntryKey } from './hosts/bot-sidebar-entry-keys'
import type { FolderRow } from './folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import { useBotSidebarList } from './sidebar/use-bot-sidebar-list'

const PIN_KEY = 'orca.botSidebarPins.v1'
const leaf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

// b and c are pinned; a is loose. Only b has a working session, c is idle.
const BOTS = [
  makeTestBot({ id: 'a', name: 'a', folderWorkspaceId: 'fw-a', sidebarOrder: 0 }),
  makeTestBot({ id: 'b', name: 'b', folderWorkspaceId: 'fw-b', sidebarOrder: 1 }),
  makeTestBot({ id: 'c', name: 'c', folderWorkspaceId: 'fw-c', sidebarOrder: 2 })
]
const STATE_OF: Record<string, 'working' | 'done'> = { 'fw-a': 'done', 'fw-b': 'working', 'fw-c': 'done' }
const keyOf = (id: string) => botSidebarEntryKey(BOTS.find((b) => b.id === id)!)

const ENTRIES: Entry[] = BOTS.map((bot) => ({
  kind: 'bot',
  id: keyOf(bot.id),
  bot,
  home: makeFolderWorkspace({
    id: bot.folderWorkspaceId,
    projectGroupId: 'bots',
    name: bot.name,
    folderPath: `/home/me/.orca/bots/${bot.id}`
  })
})) as Entry[]

function statusEntries(): [string, AgentStatusEntry][] {
  const out: [string, AgentStatusEntry][] = []
  let n = 0
  for (const bot of BOTS) {
    const paneKey = `tab-${bot.folderWorkspaceId}:${leaf(++n)}`
    out.push([
      paneKey,
      {
        paneKey,
        worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
        state: STATE_OF[bot.folderWorkspaceId]!,
        prompt: '',
        stateStartedAt: 1,
        updatedAt: 1,
        stateHistory: []
      }
    ])
  }
  return out
}

const looseFolderRow = (): FolderRow<Entry> => ({
  kind: 'folder',
  id: 'folder:none',
  folder: { id: 'none', name: 'none', icon: 'Layers', folded: false, keys: [] },
  members: []
})

beforeEach(() => {
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  vi.stubGlobal('api', { ui: { set: async () => {} } })
  localStorage.clear()
  publishBots(BOTS, { threadReplies: false, webhooks: undefined })
  // Pinned rows: b and c (in that order), unfolded.
  localStorage.setItem(PIN_KEY, JSON.stringify({ keys: [keyOf('b'), keyOf('c')], folded: false }))
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
  useAppStore.setState({
    folderWorkspaces: BOTS.map((b) =>
      makeFolderWorkspace({
        id: b.folderWorkspaceId,
        projectGroupId: 'bots',
        name: b.name,
        folderPath: `/home/me/.orca/bots/${b.id}`
      })
    ),
    agentStatusByPaneKey: acceptedAgentStatuses(statusEntries()),
    collapsedGroups: new Set<string>()
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('useBotSidebarList topCount (CR4-3): measured on the filtered rows, not the unfiltered pin block', () => {
  it('unfiltered: pinned b and c lead the list → topCount 2; under G the pinned idle c is dropped → topCount 1', async () => {
    const hook = renderHook(() => useBotSidebarList(ENTRIES, null, null, false, true))
    const current = () => hook.result.current!
    expect(
      current().visibleRows.map((r) => r.id),
      'N: both pinned rows lead the list'
    ).toEqual([keyOf('b'), keyOf('c'), keyOf('a')])
    expect(current().topCount, 'N: full pinned block').toBe(2)

    // G: only working bots stay — pinned b (working) is still first, pinned idle c is dropped,
    // loose idle a is dropped. The pinned boundary shrinks to 1.
    await act(async () => {
      current().folderProps(looseFolderRow()).onToggleGlobal()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(current().visibleRows.map((r) => r.id), 'G: only pinned working b stays').toEqual([keyOf('b')])
    expect(current().topCount, 'G: boundary follows the filtered rows').toBe(1)
  })

  it('counter-case: G where the leading pinned row is dropped (loose working row first) → topCount 0', async () => {
    // Only a (loose) is working: pinned b and c are both idle and dropped by G.
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses(
        statusEntries().map(([k, e]) => [
          k,
          { ...e, state: e.worktreeId === folderWorkspaceKey('fw-a') ? 'working' : 'done' }
        ])
      )
    })
    const hook = renderHook(() => useBotSidebarList(ENTRIES, null, null, false, true))
    const current = () => hook.result.current!
    expect(current().topCount, 'N: full pinned block').toBe(2)
    await act(async () => {
      current().folderProps(looseFolderRow()).onToggleGlobal()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(current().visibleRows.map((r) => r.id), 'G: loose working a only').toEqual([keyOf('a')])
    expect(current().topCount, 'G: no pinned row left at the top').toBe(0)
  })
})
