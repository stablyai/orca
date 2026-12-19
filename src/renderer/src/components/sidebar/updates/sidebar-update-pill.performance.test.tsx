// @vitest-environment happy-dom
import { Profiler } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { AgentCliUpdateHost } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type { AppState } from '@/store/types'
import type { AgentCliUpdateAgent } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import * as model from './sidebar-update-pill-model'
import { SidebarUpdatePillGate } from './SidebarUpdatePillGate'

const init = useAppStore.getState()
const cli = (agent: AgentCliUpdateAgent) => ({
  agent,
  installedVersion: '1',
  latestVersion: '2',
  command: 'u',
  runnable: true
})

describe('sidebar update pill performance', () => {
  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    useAppStore.setState(init, true)
    vi.restoreAllMocks()
  })

  it.each([12, 120])(
    '0 gate re-renders on unrelated writes, CLI map updates (%i hosts), and download ticks',
    (n) => {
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
        act(() =>
          useAppStore.setState({
            sidebarWidth: 220 + i,
            runtimeEnvironments: cat(i),
            agentCliUpdates: new Map(hosts)
          })
        )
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
        const show = useAppStore(
          (s) =>
            !s.updateCardVisible &&
            Boolean(
              model.classifyAppKind(
                s.updateStatus,
                s.dismissedUpdateVersion,
                s.updateUserInitiatedCycle,
                false
              )
            )
        )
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
    }
  )
})
