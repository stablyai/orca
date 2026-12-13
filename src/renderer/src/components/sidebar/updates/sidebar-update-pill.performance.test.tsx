// @vitest-environment happy-dom
import { Profiler } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeAgentCliUpdateCardMemory } from '@/components/agent-cli-update/agent-cli-update-card-offer'
import { useAppStore } from '@/store/index'
import type { AgentCliUpdateHost } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type { AppState } from '@/store/types'
import { AGENT_CLI_UPDATE_AGENTS } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import * as model from './sidebar-update-pill-model'
import { SidebarUpdatePillGate } from './SidebarUpdatePillGate'

const init = useAppStore.getState()
const cli = (agent: (typeof AGENT_CLI_UPDATE_AGENTS)[number]) => ({
  agent,
  installedVersion: '1',
  latestVersion: '2',
  command: 'u',
  runnable: true
})

describe('sidebar update pill performance', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    window.localStorage.clear()
    useAppStore.setState(init, true)
    model.resetPillMemoryCache()
    vi.restoreAllMocks()
  })

  // #66391: a hidden pill scanned retained CLI hosts on every store publication.
  it('skips retained run and offer probes on unrelated writes and resumes on map replacement', () => {
    vi.useFakeTimers()
    vi.setSystemTime(200_000_000)
    writeAgentCliUpdateCardMemory({ closedAt: Date.now(), seen: ['\nclaude\n2'] })
    const probes = { runs: 0, offers: 0 }
    const host: AgentCliUpdateHost = {
      runs: {
        get claude() {
          probes.runs++
          return undefined
        }
      },
      updates: [
        {
          ...cli('claude'),
          get latestVersion() {
            probes.offers++
            return '2'
          }
        }
      ]
    }
    const hosts = new Map([['', host]])
    useAppStore.setState({ agentCliUpdates: hosts })
    const { unmount } = render(<SidebarUpdatePillGate />)
    const mounted = { ...probes }
    expect(mounted.runs).toBeGreaterThan(0)
    expect(mounted.offers).toBeGreaterThan(0)
    for (let i = 0; i < 10; i++) {
      act(() => useAppStore.setState({ sidebarWidth: 250 + i }))
    }
    expect(probes).toEqual(mounted)
    act(() => useAppStore.setState({ agentCliUpdates: new Map(hosts) }))
    expect(probes.runs).toBeGreaterThan(mounted.runs)
    expect(probes.offers).toBeGreaterThan(mounted.offers)
    unmount()
    const detached = { ...probes }
    useAppStore.setState({ agentCliUpdates: new Map(hosts) })
    expect(probes).toEqual(detached)
  })

  it.each([12, 120])('0 gate re-renders on unrelated writes (%i hosts) and download ticks', (n) => {
    const envs = Array.from({ length: n }, (_, i) => ({
      id: `e-${i}`,
      name: `H${i}`,
      lastUsedAt: 1
    }))
    const hosts = new Map<string, AgentCliUpdateHost>(
      envs.map((e, i) => [e.id, { updates: i ? [] : [cli('claude')], runs: {} }])
    )
    const cat = (t: number): AppState['runtimeEnvironments'] => {
      const next = envs.map((e) => ({ ...e, lastUsedAt: t }))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read id/name/lastUsedAt/length only.
      return next as unknown as AppState['runtimeEnvironments']
    }
    let reads = 0
    const dl = (p: number): model.PillState['updateStatus'] => ({
      state: 'downloading',
      version: '1.5.0',
      get percent() {
        reads++
        return p
      }
    })
    useAppStore.setState({ agentCliUpdates: new Map(), runtimeEnvironments: cat(1) })
    let gateRenders = 0
    render(
      <Profiler
        id="gate"
        onRender={() => {
          gateRenders++
        }}
      >
        <SidebarUpdatePillGate />
      </Profiler>
    )
    const gateBefore = gateRenders
    for (let i = 2; i <= 20; i++) {
      act(() => useAppStore.setState({ sidebarWidth: 220 + i, runtimeEnvironments: cat(i) }))
    }
    expect(gateRenders - gateBefore).toBe(0)

    useAppStore.setState({
      updateStatus: dl(1),
      agentCliUpdates: hosts,
      runtimeEnvironments: cat(1)
    })
    let selRenders = 0
    const Sub = () => {
      selRenders++
      const show = useAppStore((s) => {
        const { updateStatus, dismissedUpdateVersion, updateUserInitiatedCycle } = s
        const kind = model.classifyAppKind(
          updateStatus,
          dismissedUpdateVersion,
          updateUserInitiatedCycle,
          false
        )
        return model.selectHasSidebarUpdatePill(!!kind, s.agentCliUpdates)
      })
      return show ? <div /> : null
    }
    render(<Sub />)
    const selBefore = selRenders
    for (let i = 2; i <= 50; i++) {
      act(() =>
        useAppStore.setState({
          sidebarWidth: 220 + i,
          runtimeEnvironments: cat(i),
          updateStatus: dl(i)
        })
      )
    }
    expect(selRenders - selBefore).toBe(0)
    expect(reads).toBe(0)
  })

  it('mounts 0 AgentCliUpdateList rows while collapsed for 30 running CLIs', async () => {
    const hosts = new Map<string, AgentCliUpdateHost>()
    for (let i = 0; i < 30; i++) {
      const a = AGENT_CLI_UPDATE_AGENTS[i % AGENT_CLI_UPDATE_AGENTS.length]!
      hosts.set(`e-${i}`, { updates: [cli(a)], runs: { [a]: { phase: 'running' } } })
    }
    useAppStore.setState({ agentCliUpdates: hosts })
    const { container } = render(<SidebarUpdatePillGate />)
    await screen.findByText('Updating 1/30…')
    expect(container.querySelectorAll('.animate-spin, .loading-spinner')).toHaveLength(1)
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()
  })
})
