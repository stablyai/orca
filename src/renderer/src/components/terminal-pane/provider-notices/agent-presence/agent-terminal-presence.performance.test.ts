// Perf contract for #58918 (STA-20387): a tab write must not query the shared tab owner index with the
// previous tab map, which rewinds the index for every other reader.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type * as TerminalTabOwnerIndexModule from '@/store/terminals/ownership/terminal-tab-owner-index'

const { testStore } = await vi.hoisted(async () => {
  const { create } = await import('zustand')
  return { testStore: create<Record<string, unknown>>(() => ({})) }
})
vi.mock('@/store/index', () => ({ useAppStore: testStore }))

const ownerLookups = vi.hoisted(() => {
  const maps: unknown[] = []
  return { maps }
})
vi.mock('@/store/terminals/ownership/terminal-tab-owner-index', async (importOriginal) => {
  const actual = await importOriginal<typeof TerminalTabOwnerIndexModule>()
  return {
    ...actual,
    getTerminalTabOwnerWorktreeId: (
      ...args: Parameters<typeof actual.getTerminalTabOwnerWorktreeId>
    ) => {
      ownerLookups.maps.push(args[0])
      return actual.getTerminalTabOwnerWorktreeId(...args)
    }
  }
})

import { whenAgentTerminalAppears } from './agent-terminal-presence'

function makeTab(id: string, title: string): TerminalTab {
  return {
    id,
    worktreeId: 'wt-1',
    ptyId: null,
    title,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

/** A native chat's status: it matches no terminal tab, so each tab write checks for new tab ids. */
function chatStatuses() {
  const now = 1_000
  const entry: AgentStatusEntry = {
    paneKey: 'chat-1:leaf-1',
    agentType: 'claude',
    state: 'working',
    prompt: '',
    updatedAt: now,
    stateStartedAt: now,
    stateHistory: []
  }
  return acceptedAgentStatuses([['chat-1:leaf-1', entry]])
}

let stop: (() => void) | null = null

afterEach(() => {
  stop?.()
  stop = null
  ownerLookups.maps.length = 0
  testStore.setState({
    tabsByWorktree: {},
    agentStatusByPaneKey: acceptedAgentStatuses(),
    paneForegroundAgentByPaneKey: {}
  })
})

function watch(tabsByWorktree: Record<string, TerminalTab[]>, statuses = chatStatuses()) {
  testStore.setState({
    tabsByWorktree,
    agentStatusByPaneKey: statuses,
    paneForegroundAgentByPaneKey: {}
  })
  const onAppear = vi.fn()
  stop = whenAgentTerminalAppears('claude', onAppear)
  ownerLookups.maps.length = 0
  return onAppear
}

describe('whenAgentTerminalAppears', () => {
  it('never asks the shared tab owner index about the previous tab map on title updates', () => {
    const tabsByWorktree = {
      'wt-1': [makeTab('tab-1', 'bash')],
      'wt-2': [makeTab('tab-2', 'bash')]
    }
    const onAppear = watch(tabsByWorktree)

    testStore.setState({
      tabsByWorktree: replaceRecordEntries(tabsByWorktree, [
        ['wt-1', [makeTab('tab-1', 'bash - npm test')]]
      ])
    })

    expect(ownerLookups.maps).not.toContain(tabsByWorktree)
    expect(onAppear).not.toHaveBeenCalled()
  })

  it('treats a tab moved between workspaces as not new', () => {
    const statuses = chatStatuses()
    const tabsByWorktree: Record<string, TerminalTab[]> = {
      'wt-1': [makeTab('tab-1', 'bash')],
      'wt-2': []
    }
    const onAppear = watch(tabsByWorktree, statuses)
    const entriesSpy = vi.spyOn(statuses, 'entries')

    testStore.setState({
      tabsByWorktree: replaceRecordEntries(tabsByWorktree, [
        ['wt-1', []],
        ['wt-2', [makeTab('tab-1', 'bash')]]
      ])
    })

    expect(ownerLookups.maps).not.toContain(tabsByWorktree)
    expect(entriesSpy).not.toHaveBeenCalled()
    expect(onAppear).not.toHaveBeenCalled()
  })
})
