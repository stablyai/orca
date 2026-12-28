// @vitest-environment happy-dom
// Perf contract (#48610, agent CLI update card): each path below did quadratic or hidden work. Unrelated
// store writes re-joined every checked host with the host list (a host's last-used time must not re-render
// readers either, and with no other host's updates a catalog change must not read it at all), a dismissed
// offer scanned the seen list per release, and a collapsed list built and mounted every row.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AgentCliUpdateHost } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type { AppState } from '@/store/types'
import { useAgentCliUpdateGroups } from './use-agent-cli-update-groups'

const SIZES = [12, 120]
const initial = useAppStore.getState()

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

/** A copy of `values` whose element reads each bump `counter.reads`. */
function countedList<T>(values: readonly T[], counter: { reads: number }): T[] {
  const list: T[] = []
  values.forEach((value, index) =>
    Object.defineProperty(list, index, {
      enumerable: true,
      get: () => {
        counter.reads++
        return value
      }
    })
  )
  return list
}

describe('agent CLI update card work', () => {
  it.each(SIZES)('reads no host list on unrelated store writes with %i checked hosts', (hosts) => {
    const counter = { reads: 0 }
    const environments = Array.from({ length: hosts }, (_, index) => ({
      id: `env-${index}`,
      name: `Host ${index}`
    }))
    // Checked hosts the card keeps with nothing to offer, as each paired host's answer leaves them, and
    // one with an offer so the names are needed.
    const checked = new Map<string, AgentCliUpdateHost>(
      environments.map((environment, index) => [
        environment.id,
        {
          updates:
            index === 0
              ? [
                  {
                    agent: 'claude',
                    installedVersion: '1',
                    latestVersion: '2',
                    command: 'claude update',
                    runnable: true
                  }
                ]
              : [],
          runs: {}
        }
      ])
    )
    useAppStore.setState({
      agentCliUpdates: checked,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only id, name and length.
      runtimeEnvironments: countedList(
        environments,
        counter
      ) as unknown as AppState['runtimeEnvironments']
    })
    const { result } = renderHook(() => useAgentCliUpdateGroups())
    expect(result.current[0]?.label).toBe('Host 0')
    counter.reads = 0
    for (let write = 0; write < 10; write++) {
      act(() => useAppStore.setState({ sidebarWidth: 200 + write }))
    }
    expect(counter.reads).toBe(0)
  })
})
