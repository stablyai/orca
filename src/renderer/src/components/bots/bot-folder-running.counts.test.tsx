// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry, AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { AppState } from '@/store/types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import { useFolderRunning } from './bot-folder-running'

// Real store + real projection path for useFolderRunning (previously mocked out everywhere and
// referenced by 0 tests). The hook counts from `agentStatusByPaneKey` (the status rows) and
// `unreadAgentCompletionPanes` (the done-unread markers); no product file is touched.

const leaf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** Installs the given sessions on the real app store (same shape as viewWithSessions in
 *  folder-filter-state.test.ts); returns the pane keys per home in the order given. */
type SeedState = AgentStatusState | { readonly state: AgentStatusState; readonly restoredUnconfirmed?: boolean }

function seedSessions(sessions: Record<string, SeedState[]>): Record<string, string[]> {
  const tabsByWorktree: Record<string, unknown[]> = {}
  const rows: [string, AgentStatusEntry][] = []
  const keysByHome: Record<string, string[]> = {}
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
    keysByHome[homeId] = states.map((seed, i) => {
      const paneKey = `${tabId}:${leaves[i]}`
      const state = typeof seed === 'string' ? seed : seed.state
      const restoredUnconfirmed = typeof seed === 'string' ? undefined : seed.restoredUnconfirmed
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
          ...(restoredUnconfirmed ? { restoredUnconfirmed: true } : {})
        }
      ])
      return paneKey
    })
  }
  useAppStore.setState({
    tabsByWorktree: tabsByWorktree as AppState['tabsByWorktree'],
    agentStatusByPaneKey: acceptedAgentStatuses(rows) as never,
    unreadAgentCompletionPanes: {}
  })
  return keysByHome
}

const bot = (id: string, homeId: string, opts: { paused?: boolean } = {}): Entry =>
  ({
    kind: 'bot',
    id,
    bot: makeTestBot({ id, name: id, folderWorkspaceId: homeId, paused: opts.paused ?? false }),
    home: makeFolderWorkspace({ id: homeId, folderPath: `/bots/${id}` })
  }) as Entry

const mount = (members: Entry[]) => renderHook(() => useFolderRunning(members)).result.current

beforeEach(() => {
  useAppStore.setState({ unreadAgentCompletionPanes: {} })
})

afterEach(() => {
  useAppStore.setState({ unreadAgentCompletionPanes: {} })
})

describe('useFolderRunning counts from the status rows', () => {
  it('two working sessions on one bot => sessions 2, runningBots 1; a second working bot adds 1 bot and its sessions', () => {
    seedSessions({ 'h-a': ['working', 'working'], 'h-b': ['working'] })
    const got = mount([bot('a', 'h-a'), bot('b', 'h-b')])
    expect(got, 'same bot two working sessions + a second bot').toEqual({
      sessions: 3,
      runningBots: 2,
      doneUnread: 0
    })
    // one-bot case alone: sessions=2, runningBots=1 (not 2).
    const solo = mount([bot('a', 'h-a')])
    expect(solo, 'one bot with two working sessions').toEqual({ sessions: 2, runningBots: 1, doneUnread: 0 })
  })

  it('done rows count in doneUnread only when the unread marker is present', () => {
    const keys = seedSessions({ 'h-c': ['done', 'done'] })
    useAppStore.setState({ unreadAgentCompletionPanes: { [keys['h-c']![0]!]: 'agent-completion' } as never })
    const got = mount([bot('c', 'h-c')])
    expect(got, 'one of two done rows marked unread').toEqual({ sessions: 0, runningBots: 0, doneUnread: 1 })
    // counter-case: done rows without any marker count zero.
    useAppStore.setState({ unreadAgentCompletionPanes: {} })
    expect(mount([bot('c', 'h-c')]), 'done rows with no marker').toEqual({
      sessions: 0,
      runningBots: 0,
      doneUnread: 0
    })
  })

  it('a paused bot is skipped even when its home has working rows', () => {
    seedSessions({ 'h-p': ['working', 'done'] })
    expect(mount([bot('p', 'h-p', { paused: true })]), 'paused bot skipped').toEqual({
      sessions: 0,
      runningBots: 0,
      doneUnread: 0
    })
    // same rows, unpaused bot counts (proves the zero above is the paused skip, not missing rows).
    expect(mount([bot('p', 'h-p')]), 'unpaused bot same rows').toEqual({
      sessions: 1,
      runningBots: 1,
      doneUnread: 0
    })
  })

  it('a restoredUnconfirmed working row is not counted (CR4-1), and a confirmed working row is', () => {
    seedSessions({ 'h-r': [{ state: 'working', restoredUnconfirmed: true }] })
    expect(mount([bot('r', 'h-r')]), 'restored working row never counts').toEqual({
      sessions: 0,
      runningBots: 0,
      doneUnread: 0
    })
    // counter-case: the same row without restoredUnconfirmed counts as working.
    seedSessions({ 'h-r': ['working'] })
    expect(mount([bot('r', 'h-r')]), 'confirmed working row counts').toEqual({
      sessions: 1,
      runningBots: 1,
      doneUnread: 0
    })
  })

  it('a home with one restoredUnconfirmed and one confirmed working row counts only the confirmed one', () => {
    seedSessions({
      'h-r': [
        { state: 'working', restoredUnconfirmed: true },
        'working'
      ]
    })
    // Each session has its own paneKey; only the confirmed row counts.
    expect(mount([bot('r', 'h-r')]), 'one restored + one confirmed row on distinct panes').toEqual({
      sessions: 1,
      runningBots: 1,
      doneUnread: 0
    })
  })

  it('a working row whose home is not in members is not counted', () => {
    seedSessions({ 'h-x': ['working'], 'h-y': ['working'] })
    expect(mount([bot('x', 'h-x')]), 'only h-x counted').toEqual({ sessions: 1, runningBots: 1, doneUnread: 0 })
  })
})
