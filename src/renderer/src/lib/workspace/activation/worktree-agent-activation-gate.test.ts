import { expect, it, vi } from 'vitest'
import { runWorktreeAgentActivationGate } from './worktree-agent-activation-gate'

const adopt = vi.hoisted(() => vi.fn())
vi.mock('./worktree-agent-live-surface-adoption', () => ({
  adoptLiveWorkspacePtySurfaces: adopt
}))

it('keeps sleeping recovery retryable after adopting a shell from partial inventory', async () => {
  const worktreeId = 'repo::/workspace'
  const paneKey = 'tab-sleeping:00000000-0000-4000-8000-000000000001'
  const resume = vi.fn(() => 1)
  const sessions = [{ id: 'standard-shell', worktreeId, agentOwnership: 'absent' as const }]
  adopt.mockResolvedValue({ surfaced: true, declinedPtyIds: [] })
  type Store = ReturnType<Parameters<typeof runWorktreeAgentActivationGate>[1]['getState']>
  const sleepingAgentSessionsByPaneKey: Store['sleepingAgentSessionsByPaneKey'] = {
    [paneKey]: {
      worktreeId,
      paneKey,
      tabId: 'tab-sleeping',
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'fixture-conversation' },
      prompt: '',
      state: 'done',
      origin: 'worktree-sleep',
      capturedAt: 1,
      updatedAt: 1
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoption is stubbed and the store reads in recovery use only the typed maps below.
  const getState = () =>
    ({
      sleepingAgentSessionsByPaneKey,
      unifiedTabsByWorktree: {},
      terminalLayoutsByTabId: {},
      tabsByWorktree: {},
      ptyIdsByTabId: {}
    }) as Store
  const deps = {
    getState,
    listSurfaceOwners: async () => null,
    resume,
    listSessions: vi
      .fn()
      .mockResolvedValueOnce({ sessions, rexInventoryUnavailable: true })
      .mockResolvedValueOnce({ sessions })
  }
  await expect(runWorktreeAgentActivationGate(worktreeId, deps)).resolves.toBe('blocked')
  expect(adopt).toHaveBeenCalledOnce()
  expect(resume).not.toHaveBeenCalled()
  await expect(runWorktreeAgentActivationGate(worktreeId, deps)).resolves.toBe('resumed')
  expect(resume).toHaveBeenCalledOnce()
})
