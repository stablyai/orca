// @vitest-environment happy-dom
// The card mark reads a confirmed distro stop even while the host's runtime status reads connected.
import React from 'react'
import { cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  useRuntimeHostMarkState,
  WorktreeCardRuntimeHostMark
} from './worktree-card-runtime-host-mark'

type MockState = {
  runtimeEnvironments: { id: string; orcadDeployment?: { kind: string } | null }[]
  wslHostStatuses: Record<string, { state: string }>
}

const state = vi.hoisted((): MockState => ({ runtimeEnvironments: [], wslHostStatuses: {} }))
const connection = vi.hoisted(() => ({ confirmed: true }))

vi.mock('@/store/index', () => ({
  useAppStore: Object.assign((select: (s: MockState) => unknown) => select(state), {
    getState: () => state,
    subscribe: () => () => {}
  })
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusSelector: () => false,
  useRuntimeHostConfirmedConnected: (environmentId: string | null) =>
    environmentId !== null && connection.confirmed
}))

function mark(environmentId: string, wslState: string | undefined, kind: string | null): string {
  // Fresh arrays: the catalog index is keyed by array identity.
  state.runtimeEnvironments = [{ id: environmentId, orcadDeployment: kind ? { kind } : null }]
  state.wslHostStatuses = wslState ? { [environmentId]: { state: wslState } } : {}
  return renderHook(() => useRuntimeHostMarkState(environmentId, false)).result.current
}

afterEach(cleanup)

function markShown(confirmed: boolean, hideWhenConnected: boolean): boolean {
  connection.confirmed = confirmed
  const { container } = render(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(WorktreeCardRuntimeHostMark, {
        hostId: 'runtime:linux-1',
        disconnected: false,
        hostLabel: null,
        hideWhenConnected
      })
    )
  )
  return container.querySelector('[data-runtime-host-mark]') !== null
}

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

  it('hides a same-server mark only once the connection is confirmed', () => {
    expect(markShown(true, true)).toBe(false)
    cleanup()
    // Checking, reconnecting and runtime-unavailable all read as unconfirmed.
    expect(markShown(false, true)).toBe(true)
  })

  it('keeps the mark of any host when hiding is off', () => {
    expect(markShown(true, false)).toBe(true)
  })
})
