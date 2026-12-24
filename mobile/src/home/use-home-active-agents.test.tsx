// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { AgentListInput } from '../agents/agent-list-rows'
import type { HomeAgentEntry, HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import { HOME_ACTIVE_DIAL_GRACE_MS, useHomeActiveAgents } from './use-home-active-agents'

type Props = {
  agentList: AgentListInput
  autoConnectHostIds: readonly string[]
  hostAttempts: Readonly<Record<string, number>>
  unreachableHosts: ReadonlySet<string>
  hostCatalogLoaded: boolean
}

const roots: Root[] = []

beforeEach(() => {
  // Time only moves forward from the real clock, so reads stamped now are this launch's.
  vi.useFakeTimers({ now: Date.now() })
})

afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => root.unmount())
  }
  vi.useRealTimers()
})

function mount(initial: Props) {
  const root = createRoot(document.createElement('div'))
  roots.push(root)
  const latest: { activePending: boolean; activeKeys: string[] } = {
    activePending: true,
    activeKeys: []
  }
  function Probe(props: Props) {
    const result = useHomeActiveAgents(
      props.agentList,
      props.autoConnectHostIds,
      props.hostAttempts,
      props.unreachableHosts,
      props.hostCatalogLoaded
    )
    latest.activePending = result.activePending
    latest.activeKeys = result.activeAgents.map((row) => row.key)
    return null
  }
  const render = (props: Props) => {
    act(() => {
      root.render(createElement(Probe, props))
    })
  }
  render(initial)
  return { latest, render }
}

const advance = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

const hosts = [{ id: 'a' }, { id: 'b' }]

function working(paneKey: string): HomeAgentEntry {
  const now = Date.now()
  const agent: RuntimeWorktreeAgentRow = {
    paneKey,
    parentPaneKey: null,
    state: 'working',
    agentType: 'claude',
    prompt: paneKey,
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: now,
    updatedAt: now,
    activity: {
      listed: true,
      status: 'working',
      unread: false,
      clearable: false,
      sortAt: now,
      title: paneKey
    }
  }
  return { worktreeId: 'wt', workspaceName: 'wt', repo: 'repo', branch: 'b', agent }
}

function loaded(hostId: string, agents: readonly HomeAgentEntry[] = []): HostWorktreeInfo {
  return {
    hostId,
    totalWorktrees: 1,
    activeCount: agents.length,
    agents,
    countsProvenAt: Date.now()
  }
}

function props(overrides: Partial<AgentListInput> & Partial<Omit<Props, 'agentList'>>): Props {
  const { autoConnectHostIds, hostAttempts, unreachableHosts, hostCatalogLoaded, ...list } =
    overrides
  return {
    agentList: { hosts, hostStates: {}, worktreeInfo: {}, now: Date.now(), ...list },
    autoConnectHostIds: autoConnectHostIds ?? ['a', 'b'],
    hostAttempts: hostAttempts ?? {},
    unreachableHosts: unreachableHosts ?? new Set(),
    hostCatalogLoaded: hostCatalogLoaded ?? true
  }
}

describe('useHomeActiveAgents', () => {
  it('does not settle on the empty list before the catalog loads', () => {
    const { latest, render } = mount(props({ hosts: [], hostCatalogLoaded: false }))
    expect(latest.activePending).toBe(false)
    render(props({ hostStates: { a: 'connecting', b: 'connecting' } }))
    expect(latest.activePending).toBe(true)
  })

  it('settles once the catalog loads with no paired computers', () => {
    const { latest, render } = mount(props({ hosts: [], hostCatalogLoaded: false }))
    render(props({ hosts: [] }))
    expect(latest.activePending).toBe(false)
    render(props({ hostStates: { a: 'connecting', b: 'connecting' } }))
    expect(latest.activePending).toBe(false)
  })

  it('stays pending while every computer is on its first dial and none has loaded', () => {
    const { latest } = mount(props({ hostStates: { a: 'connecting', b: 'handshaking' } }))
    expect(latest.activePending).toBe(true)
    // No grace without a landed read: the dial itself bounds this wait.
    advance(60_000)
    expect(latest.activePending).toBe(true)
  })

  it('stays pending while a connected computer has not read yet, even after another loaded', () => {
    const { latest, render } = mount(
      props({ hostStates: { a: 'connected', b: 'connected' }, worktreeInfo: { a: loaded('a') } })
    )
    expect(latest.activePending).toBe(true)
    advance(HOME_ACTIVE_DIAL_GRACE_MS * 10)
    expect(latest.activePending).toBe(true)
    render(
      props({
        hostStates: { a: 'connected', b: 'connected' },
        worktreeInfo: { a: loaded('a'), b: loaded('b', [working('b1'), working('b2')]) }
      })
    )
    expect(latest.activePending).toBe(false)
    expect(latest.activeKeys).toHaveLength(2)
  })

  it('stops waiting on a dialing computer once the grace after the first read ends, then adds its rows', () => {
    const dialing = { a: 'connected', b: 'connecting' } as const
    const { latest, render } = mount(props({ hostStates: dialing }))
    expect(latest.activePending).toBe(true)
    advance(5_000)
    render(props({ hostStates: dialing, worktreeInfo: { a: loaded('a', [working('a1')]) } }))
    expect(latest.activePending).toBe(true)
    advance(HOME_ACTIVE_DIAL_GRACE_MS - 1)
    expect(latest.activePending).toBe(true)
    advance(1)
    expect(latest.activePending).toBe(false)
    expect(latest.activeKeys).toHaveLength(1)
    render(
      props({
        hostStates: { a: 'connected', b: 'connected' },
        worktreeInfo: { a: loaded('a', [working('a1')]), b: loaded('b', [working('b1')]) }
      })
    )
    expect(latest.activePending).toBe(false)
    expect(latest.activeKeys).toHaveLength(2)
  })

  it('stays settled when a computer the grace let go connects before its read lands', () => {
    const { latest, render } = mount(
      props({ hostStates: { a: 'connected', b: 'connecting' }, worktreeInfo: { a: loaded('a') } })
    )
    const seen = [latest.activePending]
    advance(HOME_ACTIVE_DIAL_GRACE_MS)
    seen.push(latest.activePending)
    render(
      props({ hostStates: { a: 'connected', b: 'connected' }, worktreeInfo: { a: loaded('a') } })
    )
    seen.push(latest.activePending)
    render(
      props({
        hostStates: { a: 'connected', b: 'connected' },
        worktreeInfo: { a: loaded('a'), b: loaded('b', [working('b1')]) }
      })
    )
    seen.push(latest.activePending)
    expect(seen).toEqual([true, false, false, false])
    expect(latest.activeKeys).toHaveLength(1)
  })

  it('holds for a computer that connects inside the grace until its read lands', () => {
    const { latest, render } = mount(
      props({ hostStates: { a: 'connected', b: 'connecting' }, worktreeInfo: { a: loaded('a') } })
    )
    advance(HOME_ACTIVE_DIAL_GRACE_MS / 2)
    render(
      props({ hostStates: { a: 'connected', b: 'connected' }, worktreeInfo: { a: loaded('a') } })
    )
    advance(HOME_ACTIVE_DIAL_GRACE_MS * 10)
    expect(latest.activePending).toBe(true)
    render(
      props({
        hostStates: { a: 'connected', b: 'connected' },
        worktreeInfo: { a: loaded('a'), b: loaded('b', [working('b1')]) }
      })
    )
    expect(latest.activePending).toBe(false)
    expect(latest.activeKeys).toHaveLength(1)
  })

  it('clears the grace timer when unmounted during the grace', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    mount(
      props({ hostStates: { a: 'connected', b: 'connecting' }, worktreeInfo: { a: loaded('a') } })
    )
    expect(vi.getTimerCount()).toBe(1)
    const root = roots.pop()
    act(() => root?.unmount())
    expect(vi.getTimerCount()).toBe(0)
    advance(HOME_ACTIVE_DIAL_GRACE_MS)
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })

  it('counts a refused read as landed when timing the grace', () => {
    const { latest } = mount(
      props({
        hostStates: { a: 'connected', b: 'handshaking' },
        worktreeInfo: {
          a: { hostId: 'a', totalWorktrees: 0, activeCount: 0, catalogUnavailable: true }
        }
      })
    )
    expect(latest.activePending).toBe(true)
    advance(HOME_ACTIVE_DIAL_GRACE_MS)
    expect(latest.activePending).toBe(false)
  })

  it('does not reopen when the computer that loaded is unpaired', () => {
    const { latest, render } = mount(
      props({ hostStates: { a: 'connected', b: 'connecting' }, worktreeInfo: { a: loaded('a') } })
    )
    advance(HOME_ACTIVE_DIAL_GRACE_MS)
    expect(latest.activePending).toBe(false)
    render(props({ hosts: [{ id: 'b' }], hostStates: { b: 'connecting' } }))
    expect(latest.activePending).toBe(false)
  })

  it('does not count counts restored from an earlier launch as loaded', () => {
    const { latest } = mount(
      props({
        hostStates: { a: 'connecting', b: 'connecting' },
        worktreeInfo: { a: { hostId: 'a', totalWorktrees: 2, activeCount: 0, countsProvenAt: 1 } }
      })
    )
    advance(HOME_ACTIVE_DIAL_GRACE_MS * 10)
    expect(latest.activePending).toBe(true)
  })

  it('settles once every first try is over without any read landing', () => {
    const { latest, render } = mount(props({ hostStates: { a: 'connecting', b: 'connecting' } }))
    expect(latest.activePending).toBe(true)
    render(props({ hostStates: { a: 'connecting', b: 'disconnected' }, hostAttempts: { a: 1 } }))
    expect(latest.activePending).toBe(false)
  })

  it('does not reopen once a retrying computer reports connecting again', () => {
    const { latest, render } = mount(
      props({ hostStates: { a: 'connecting' }, hosts: [{ id: 'a' }], hostAttempts: { a: 1 } })
    )
    expect(latest.activePending).toBe(false)
    render(props({ hostStates: { a: 'connecting' }, hosts: [{ id: 'a' }], hostAttempts: {} }))
    expect(latest.activePending).toBe(false)
  })

  it('treats rows kept from a last connection as landed', () => {
    const { latest } = mount(
      props({
        hosts: [{ id: 'a' }],
        hostStates: { a: 'connecting' },
        worktreeInfo: { a: { hostId: 'a', totalWorktrees: 1, activeCount: 1, lastSeenAgents: [] } }
      })
    )
    expect(latest.activePending).toBe(false)
  })

  it('ignores computers that are unreachable', () => {
    const { latest } = mount(
      props({
        hostStates: { a: 'connecting', b: 'connecting' },
        unreachableHosts: new Set(['a', 'b'])
      })
    )
    expect(latest.activePending).toBe(false)
  })
})
