// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentListInput } from '../agents/agent-list-rows'
import type { HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import { useHomeActiveAgents } from './use-home-active-agents'

type Props = {
  agentList: AgentListInput
  autoConnectHostIds: readonly string[]
  hostAttempts: Readonly<Record<string, number>>
  unreachableHosts: ReadonlySet<string>
}

const roots: Root[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => root.unmount())
  }
})

function mount(initial: Props) {
  const root = createRoot(document.createElement('div'))
  roots.push(root)
  const latest = { activePending: true }
  function Probe(props: Props) {
    const result = useHomeActiveAgents(
      props.agentList,
      props.autoConnectHostIds,
      props.hostAttempts,
      props.unreachableHosts
    )
    latest.activePending = result.activePending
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

const hosts = [{ id: 'a' }, { id: 'b' }]

function loaded(hostId: string): HostWorktreeInfo {
  return { hostId, totalWorktrees: 0, activeCount: 0, agents: [], countsProvenAt: Date.now() }
}

function props(overrides: Partial<AgentListInput> & Partial<Omit<Props, 'agentList'>>): Props {
  const { autoConnectHostIds, hostAttempts, unreachableHosts, ...list } = overrides
  return {
    agentList: { hosts, hostStates: {}, worktreeInfo: {}, now: Date.now(), ...list },
    autoConnectHostIds: autoConnectHostIds ?? ['a', 'b'],
    hostAttempts: hostAttempts ?? {},
    unreachableHosts: unreachableHosts ?? new Set()
  }
}

describe('useHomeActiveAgents', () => {
  it('is pending while every computer is on its first dial and none has loaded', () => {
    const { latest } = mount(props({ hostStates: { a: 'connecting', b: 'handshaking' } }))
    expect(latest.activePending).toBe(true)
  })

  it('is pending while a connected computer has not read yet', () => {
    const { latest } = mount(props({ hostStates: { a: 'connected', b: 'connecting' } }))
    expect(latest.activePending).toBe(true)
  })

  it('settles once one computer loads while another is still on its first dial', () => {
    const { latest, render } = mount(props({ hostStates: { a: 'connected', b: 'connecting' } }))
    expect(latest.activePending).toBe(true)
    render(
      props({ hostStates: { a: 'connected', b: 'connecting' }, worktreeInfo: { a: loaded('a') } })
    )
    expect(latest.activePending).toBe(false)
  })

  it('settles when a computer with rows loads before a dialing one', () => {
    const { latest } = mount(
      props({
        hostStates: { a: 'connected', b: 'handshaking' },
        worktreeInfo: {
          a: { hostId: 'a', totalWorktrees: 1, activeCount: 1, agents: [] }
        }
      })
    )
    expect(latest.activePending).toBe(false)
  })

  it('does not count counts restored from an earlier launch as loaded', () => {
    const { latest } = mount(
      props({
        hostStates: { a: 'connecting', b: 'connecting' },
        worktreeInfo: { a: { hostId: 'a', totalWorktrees: 2, activeCount: 0, countsProvenAt: 1 } }
      })
    )
    expect(latest.activePending).toBe(true)
  })

  it('settles once every first try is over without any read landing', () => {
    const { latest, render } = mount(props({ hostStates: { a: 'connecting', b: 'connecting' } }))
    expect(latest.activePending).toBe(true)
    render(
      props({
        hostStates: { a: 'connecting', b: 'disconnected' },
        hostAttempts: { a: 1 }
      })
    )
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
