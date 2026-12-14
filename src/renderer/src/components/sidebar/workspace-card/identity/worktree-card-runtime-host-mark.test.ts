// @vitest-environment happy-dom
// The card mark reads a confirmed distro stop even while the host's runtime status reads connected.
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useRuntimeHostMarkState } from './worktree-card-runtime-host-mark'

type MockState = {
  runtimeEnvironments: { id: string; orcadDeployment?: { kind: string } | null }[]
  wslHostStatuses: Record<string, { state: string }>
}

const state = vi.hoisted((): MockState => ({ runtimeEnvironments: [], wslHostStatuses: {} }))

vi.mock('@/store/index', () => ({
  useAppStore: Object.assign((select: (s: MockState) => unknown) => select(state), {
    getState: () => state,
    subscribe: () => () => {}
  })
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusSelector: () => false
}))

function mark(environmentId: string, wslState: string | undefined, kind: string | null): string {
  // Fresh arrays: the catalog index is keyed by array identity.
  state.runtimeEnvironments = [{ id: environmentId, orcadDeployment: kind ? { kind } : null }]
  state.wslHostStatuses = wslState ? { [environmentId]: { state: wslState } } : {}
  return renderHook(() => useRuntimeHostMarkState(environmentId, false)).result.current
}

afterEach(cleanup)

describe('workspace card runtime host mark', () => {
  it('shows a connected WSL host as stopped once main confirms its distro stopped', () => {
    expect(mark('wsl:ubuntu', 'ready', 'wsl')).toBe('connected')
    expect(mark('wsl:ubuntu', 'distro-stopped', 'wsl')).toBe('distro-stopped')
    expect(mark('wsl:ubuntu', 'unverifiable', 'wsl')).toBe('connected')
  })

  it('ignores a stopped status for a host whose WSL link is hidden', () => {
    expect(mark('wsl:ubuntu', 'distro-stopped', 'ssh')).toBe('connected')
    expect(mark('wsl:ubuntu', 'distro-stopped', null)).toBe('connected')
  })
})
