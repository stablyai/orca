// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentListStatus } from '../../../src/shared/agent-status/presentation/agent-list-status'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { AgentListInput, AgentListRow } from '../agents/agent-list-rows'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { HomeAgentEntry, HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import type * as UseHomeActiveAgentsExports from './use-home-active-agents'

const LAUNCH_TIME = 1_000_000

type HookModule = typeof UseHomeActiveAgentsExports

type HookProps = {
  agentList: AgentListInput
  autoConnectHostIds: readonly string[]
  hostAttempts: Readonly<Record<string, number>>
  unreachableHosts: ReadonlySet<string>
}

type ProbeResult = {
  activeAgents: AgentListRow[]
  activePending: boolean
}

function makeAgentEntry(
  paneKey: string,
  status: AgentListStatus = 'working',
  sortAt = LAUNCH_TIME
): HomeAgentEntry {
  const agent: RuntimeWorktreeAgentRow = {
    paneKey,
    parentPaneKey: null,
    state: status === 'working' ? 'working' : 'done',
    agentType: 'claude',
    prompt: paneKey,
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: sortAt,
    updatedAt: sortAt,
    activity: {
      listed: true,
      status,
      unread: false,
      clearable: false,
      sortAt,
      title: paneKey
    }
  }
  return { worktreeId: 'wt-1', workspaceName: 'workspace', repo: 'repo', branch: 'main', agent }
}

function liveWorktreeInfo(
  hostId: string,
  agents: readonly HomeAgentEntry[],
  countsProvenAt = LAUNCH_TIME + 100
): HostWorktreeInfo {
  return {
    hostId,
    totalWorktrees: Math.max(1, agents.length),
    activeCount: agents.length,
    agents,
    countsProvenAt
  }
}

function cachedWorktreeInfo(hostId: string, activeCount = 3): HostWorktreeInfo {
  return {
    hostId,
    totalWorktrees: 10,
    activeCount,
    countsProvenAt: LAUNCH_TIME - 60_000
  }
}

async function loadFreshHook(): Promise<HookModule> {
  vi.resetModules()
  return import('./use-home-active-agents')
}

function mountProbe(mod: HookModule, initial: HookProps) {
  const root: Root = createRoot(document.createElement('div'))
  const latest: ProbeResult = { activeAgents: [], activePending: true }

  function Probe(props: HookProps) {
    const result = mod.useHomeActiveAgents(
      props.agentList,
      props.autoConnectHostIds,
      props.hostAttempts,
      props.unreachableHosts
    )
    latest.activeAgents = result.activeAgents
    latest.activePending = result.activePending
    return null
  }

  const render = (next: HookProps) => {
    act(() => {
      root.render(createElement(Probe, next))
    })
  }

  render(initial)
  return {
    latest,
    render,
    unmount: () => {
      act(() => {
        root.unmount()
      })
    }
  }
}

function makeProps(args: {
  hosts: readonly string[]
  hostStates: Readonly<Record<string, ConnectionState>>
  worktreeInfo?: Readonly<Record<string, HostWorktreeInfo>>
}): HookProps {
  return {
    agentList: {
      hosts: args.hosts.map((id) => ({ id })),
      hostStates: args.hostStates,
      worktreeInfo: args.worktreeInfo ?? {},
      now: Date.now()
    },
    autoConnectHostIds: args.hosts,
    hostAttempts: {},
    unreachableHosts: new Set()
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(LAUNCH_TIME)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useHomeActiveAgents', () => {
  it('settles activePending once the dialing cap elapses while another host is stuck dialing Relay, and delivers late agents when it connects', async () => {
    const mod = await loadFreshHook()
    const hostAAgent = makeAgentEntry('agent-a', 'working', LAUNCH_TIME + 100)
    const hostBAgent = makeAgentEntry('agent-b', 'waiting', LAUNCH_TIME + 15_000)
    const probe = mountProbe(
      mod,
      makeProps({
        hosts: ['host-a', 'host-b'],
        hostStates: { 'host-a': 'connected', 'host-b': 'connecting' },
        worktreeInfo: {
          'host-a': liveWorktreeInfo('host-a', [hostAAgent]),
          'host-b': cachedWorktreeInfo('host-b', 2)
        }
      })
    )

    expect(probe.latest.activePending).toBe(true)
    expect(probe.latest.activeAgents.map((row) => row.key)).toEqual(['host-a:agent-a'])

    act(() => {
      vi.advanceTimersByTime(5_000)
    })
    expect(probe.latest.activePending).toBe(false)
    expect(probe.latest.activeAgents.map((row) => row.key)).toEqual(['host-a:agent-a'])

    // Host B finishes connecting later and delivers a live agent without reopening placeholders.
    act(() => {
      vi.advanceTimersByTime(10_000)
    })
    probe.render(
      makeProps({
        hosts: ['host-a', 'host-b'],
        hostStates: { 'host-a': 'connected', 'host-b': 'connected' },
        worktreeInfo: {
          'host-a': liveWorktreeInfo('host-a', [hostAAgent]),
          'host-b': liveWorktreeInfo('host-b', [hostBAgent], LAUNCH_TIME + 15_000)
        }
      })
    )
    expect(probe.latest.activePending).toBe(false)
    expect(probe.latest.activeAgents.map((row) => row.key)).toEqual([
      'host-b:agent-b',
      'host-a:agent-a'
    ])

    probe.unmount()
  })

  it('settles cleanly when all paired hosts stay offline dialing Relay', async () => {
    const mod = await loadFreshHook()
    const probe = mountProbe(
      mod,
      makeProps({
        hosts: ['host-a', 'host-b'],
        hostStates: { 'host-a': 'connecting', 'host-b': 'connecting' },
        worktreeInfo: {
          'host-a': cachedWorktreeInfo('host-a', 2),
          'host-b': cachedWorktreeInfo('host-b', 1)
        }
      })
    )

    expect(probe.latest.activePending).toBe(true)
    act(() => {
      vi.advanceTimersByTime(5_000)
    })
    expect(probe.latest.activePending).toBe(false)
    expect(probe.latest.activeAgents).toEqual([])

    probe.unmount()
  })
})
