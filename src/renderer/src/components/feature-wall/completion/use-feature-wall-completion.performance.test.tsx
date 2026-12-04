// @vitest-environment happy-dom
// Perf contract (PR #57105, feature tour usage completion): live Codex/Claude rate-limit updates
// must not re-invoke account-list IPC (and main-process sync fs scans) while membership is unchanged.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { useFeatureWallCompletion } from './use-feature-wall-completion'

const FIXED_NOW = Date.parse('2026-06-02T12:00:00Z')
const initial = useAppStore.getState()

afterEach(() => {
  cleanup()
  localStorage.clear()
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
})

describe('useFeatureWallCompletion usage account reads', () => {
  it.each([100, 1_000])(
    'performs zero extra account-list reads across %i live Codex rate-limit updates while updating completion on state and membership changes',
    async (updates) => {
      const claudeList = vi.fn(async (): Promise<{ accounts: { id: string }[] }> => ({
        accounts: []
      }))
      const codexList = vi.fn(async (): Promise<{ accounts: { id: string }[] }> => ({
        accounts: []
      }))
      const previousApi = window.api
      const stubApi = {
        ...previousApi,
        claudeAccounts: { list: claudeList },
        codexAccounts: { list: codexList }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stubs only the account list IPC methods called by useFeatureWallCompletion.
      window.api = stubApi as unknown as typeof window.api
      try {
        useAppStore.setState({
          settings: getDefaultSettings('/tmp/orca-feature-wall-test'),
          fetchRateLimits: vi.fn(async () => {}),
          rateLimits: { ...initial.rateLimits, claude: null, codex: null }
        })
        const { result } = renderHook(() =>
          useFeatureWallCompletion(true, false, false, false, false)
        )
        await act(async () => {
          await Promise.resolve()
        })
        expect(claudeList).toHaveBeenCalledTimes(1)
        expect(codexList).toHaveBeenCalledTimes(1)
        act(() => {
          result.current.markAgentStepVisited('usage')
        })
        expect(result.current.agentStepDone.usage).toBe(false)

        for (let i = 1; i <= updates; i += 1) {
          act(() => {
            useAppStore.setState((state) => ({
              rateLimits: {
                ...state.rateLimits,
                codex: {
                  provider: 'codex',
                  session: {
                    usedPercent: i % 100,
                    windowMinutes: 300,
                    resetsAt: FIXED_NOW + 3_600_000,
                    resetDescription: '1:00 PM'
                  },
                  weekly: null,
                  updatedAt: FIXED_NOW + i,
                  error: null,
                  status: 'ok'
                }
              }
            }))
          })
        }
        // Usage state transition still flips completion without any extra account-list IPC calls.
        expect(result.current.agentStepDone.usage).toBe(true)
        expect(claudeList).toHaveBeenCalledTimes(1)
        expect(codexList).toHaveBeenCalledTimes(1)

        // Account membership change in settings still triggers a fresh roster read.
        codexList.mockResolvedValueOnce({ accounts: [{ id: 'acct-1' }] })
        await act(async () => {
          useAppStore.setState((state) => ({
            settings: state.settings
              ? {
                  ...state.settings,
                  codexManagedAccounts: [
                    {
                      id: 'acct-1',
                      email: 'a@example.test',
                      managedHomePath: '/tmp/codex-a',
                      managedHomeRuntime: 'host',
                      createdAt: 1,
                      updatedAt: 1,
                      lastAuthenticatedAt: 1
                    }
                  ]
                }
              : state.settings
          }))
          await Promise.resolve()
        })
        expect(codexList).toHaveBeenCalledTimes(2)
      } finally {
        window.api = previousApi
      }
    }
  )

  it('re-reads accounts when membership changes while an earlier roster read is still in flight', async () => {
    const firstCodex = Promise.withResolvers<{ accounts: { id: string }[] }>()
    const secondCodex = Promise.withResolvers<{ accounts: { id: string }[] }>()
    const claudeList = vi.fn(async (): Promise<{ accounts: { id: string }[] }> => ({
      accounts: []
    }))
    const codexList = vi
      .fn<() => Promise<{ accounts: { id: string }[] }>>()
      .mockReturnValueOnce(firstCodex.promise)
      .mockReturnValueOnce(secondCodex.promise)
    const previousApi = window.api
    const stubApi = {
      ...previousApi,
      claudeAccounts: { list: claudeList },
      codexAccounts: { list: codexList }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stubs only the account list IPC methods called by useFeatureWallCompletion.
    window.api = stubApi as unknown as typeof window.api
    try {
      useAppStore.setState({
        settings: getDefaultSettings('/tmp/orca-feature-wall-race'),
        fetchRateLimits: vi.fn(async () => {}),
        rateLimits: { ...initial.rateLimits, claude: null, codex: null }
      })
      const { result } = renderHook(() =>
        useFeatureWallCompletion(true, false, false, false, false)
      )
      act(() => {
        result.current.markAgentStepVisited('usage')
      })
      expect(codexList).toHaveBeenCalledTimes(1)

      // Membership changes before firstCodex settles -> must issue a fresh list read.
      act(() => {
        useAppStore.setState((state) => ({
          settings: state.settings
            ? {
                ...state.settings,
                codexManagedAccounts: [
                  {
                    id: 'acct-1',
                    email: 'a@example.test',
                    managedHomePath: '/tmp/codex-a',
                    managedHomeRuntime: 'host',
                    createdAt: 1,
                    updatedAt: 1,
                    lastAuthenticatedAt: 1
                  }
                ]
              }
            : state.settings
        }))
      })
      expect(codexList).toHaveBeenCalledTimes(2)

      // Newer second response resolves first (1 account), then stale first response resolves (0 accounts).
      await act(async () => {
        secondCodex.resolve({ accounts: [{ id: 'acct-1' }] })
        await Promise.resolve()
      })
      expect(result.current.agentStepDone.usage).toBe(true)
      await act(async () => {
        firstCodex.resolve({ accounts: [] })
        await Promise.resolve()
      })
      expect(result.current.agentStepDone.usage).toBe(true)
    } finally {
      window.api = previousApi
    }
  })

  it('discards stale overlapping focus roster reads via generation fence', async () => {
    const initialCodex = Promise.withResolvers<{ accounts: { id: string }[] }>()
    const focusNewer = Promise.withResolvers<{ accounts: { id: string }[] }>()
    const claudeList = vi.fn(async (): Promise<{ accounts: { id: string }[] }> => ({
      accounts: []
    }))
    const codexList = vi
      .fn<() => Promise<{ accounts: { id: string }[] }>>()
      .mockReturnValueOnce(initialCodex.promise)
      .mockReturnValueOnce(focusNewer.promise)
    const previousApi = window.api
    const stubApi = {
      ...previousApi,
      claudeAccounts: { list: claudeList },
      codexAccounts: { list: codexList }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stubs only the account list IPC methods called by useFeatureWallCompletion.
    window.api = stubApi as unknown as typeof window.api
    try {
      useAppStore.setState({
        settings: getDefaultSettings('/tmp/orca-feature-wall-focus-race'),
        fetchRateLimits: vi.fn(async () => {}),
        rateLimits: { ...initial.rateLimits, claude: null, codex: null }
      })
      const { result } = renderHook(() =>
        useFeatureWallCompletion(true, false, false, false, false)
      )
      act(() => {
        result.current.markAgentStepVisited('usage')
      })
      expect(codexList).toHaveBeenCalledTimes(1)

      // Focus triggers a newer read within the same effect; newer resolves empty, then older resolves non-empty.
      act(() => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(codexList).toHaveBeenCalledTimes(2)
      await act(async () => {
        focusNewer.resolve({ accounts: [] })
        await Promise.resolve()
      })
      await act(async () => {
        initialCodex.resolve({ accounts: [{ id: 'stale-acct' }] })
        await Promise.resolve()
      })
      expect(result.current.agentStepDone.usage).toBe(false)
    } finally {
      window.api = previousApi
    }
  })
})
