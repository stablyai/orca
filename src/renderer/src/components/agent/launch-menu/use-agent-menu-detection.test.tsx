// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  useAgentMenuDetection,
  resetLocalPickerRefreshCooldownForTests
} from './use-agent-menu-detection'
import { useAppStore } from '@/store/index'
import type {
  AgentDetectionTarget,
  UseDetectedAgentsResult
} from '@/lib/agent-session/launch/inventory/useDetectedAgents'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetLocalPickerRefreshCooldownForTests()
})

const LOCAL_TARGET: AgentDetectionTarget = { kind: 'local', worktreeId: 'wt-1' }

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies only the store members the picker-refresh effect reads.
  return value as T
}

function stubStore(members: {
  readLocalAgentInventoryRefusal: () => string | null
  refreshDetectedAgents: (worktreeId?: string | null) => Promise<unknown[]>
  ensureDetectedAgents?: (worktreeId?: string | null) => Promise<unknown[]>
}): void {
  vi.spyOn(useAppStore, 'getState').mockReturnValue(
    stub({
      readLocalAgentInventoryRefusal: members.readLocalAgentInventoryRefusal,
      refreshDetectedAgents: members.refreshDetectedAgents,
      ...(members.ensureDetectedAgents
        ? { ensureDetectedAgents: members.ensureDetectedAgents }
        : {})
    })
  )
}

function baseAcquired(): UseDetectedAgentsResult {
  return {
    detectedIds: ['claude'],
    isLoading: false,
    detectionFailed: false,
    isRefreshing: false,
    needsServerUpdate: false,
    hostUnavailableReason: null,
    hostChecking: false,
    refresh: vi.fn()
  }
}

function Probe({
  acquired,
  target,
  open
}: {
  acquired: UseDetectedAgentsResult
  target: AgentDetectionTarget | undefined
  open: boolean
}) {
  useAgentMenuDetection({
    acquired,
    detectionTarget: target,
    unresolvedTarget: false,
    open,
    terminalOffered: true
  })
  return <div />
}

describe('useAgentMenuDetection local picker refresh', () => {
  it('background-refreshes the local list when the picker opens', async () => {
    const refresh = vi.fn().mockResolvedValue([])
    stubStore({ readLocalAgentInventoryRefusal: () => null, refreshDetectedAgents: refresh })
    const view = render(<Probe acquired={baseAcquired()} target={LOCAL_TARGET} open={false} />)
    await act(async () => {
      view.rerender(<Probe acquired={baseAcquired()} target={LOCAL_TARGET} open={true} />)
    })
    expect(refresh).toHaveBeenCalledWith('wt-1')
  })

  it('stays inside the cooldown on an immediate reopen', async () => {
    const refresh = vi.fn().mockResolvedValue([])
    stubStore({ readLocalAgentInventoryRefusal: () => null, refreshDetectedAgents: refresh })
    const view = render(<Probe acquired={baseAcquired()} target={LOCAL_TARGET} open={false} />)
    await act(async () => {
      view.rerender(<Probe acquired={baseAcquired()} target={LOCAL_TARGET} open={true} />)
    })
    expect(refresh).toHaveBeenCalledTimes(1)
    // Close and reopen within the cooldown: no second probe.
    await act(async () => {
      view.rerender(<Probe acquired={baseAcquired()} target={LOCAL_TARGET} open={false} />)
      view.rerender(<Probe acquired={baseAcquired()} target={LOCAL_TARGET} open={true} />)
    })
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('never refreshes while the WSL refusal stands', async () => {
    const refresh = vi.fn().mockResolvedValue([])
    stubStore({
      readLocalAgentInventoryRefusal: () => 'stopped',
      refreshDetectedAgents: refresh,
      ensureDetectedAgents: vi.fn().mockResolvedValue([])
    })
    const view = render(<Probe acquired={baseAcquired()} target={LOCAL_TARGET} open={false} />)
    await act(async () => {
      view.rerender(<Probe acquired={baseAcquired()} target={LOCAL_TARGET} open={true} />)
    })
    expect(refresh).not.toHaveBeenCalled()
  })

  it('does not probe a remote target', async () => {
    const refresh = vi.fn().mockResolvedValue([])
    stubStore({ readLocalAgentInventoryRefusal: () => null, refreshDetectedAgents: refresh })
    const view = render(
      <Probe acquired={baseAcquired()} target={{ kind: 'ssh', connectionId: 'c1' }} open={false} />
    )
    await act(async () => {
      view.rerender(
        <Probe acquired={baseAcquired()} target={{ kind: 'ssh', connectionId: 'c1' }} open={true} />
      )
    })
    expect(refresh).not.toHaveBeenCalled()
  })
})
