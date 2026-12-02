import { vi, type Mock } from 'vitest'

export type StoreCascadesMockApi = {
  worktrees: {
    create: Mock
    remove: Mock
    forceDeletePreservedBranch: Mock
    updateMeta: Mock
  }
  repos: { list: Mock; add: Mock; remove: Mock; update: Mock; pickFolder: Mock }
  pty: { kill: Mock; inspectProcess: Mock }
  runtime: { call: Mock }
  gh: { prForBranch: Mock; issue: Mock }
  settings: { get: Mock; getCommitted: Mock; set: Mock }
  runtimeEnvironments: { call: Mock }
  cache: { getGitHub: Mock; setGitHub: Mock }
}

/** window.api double shared by the store cascade suites; installs itself on globalThis. */
export function createStoreCascadesMockApi(): StoreCascadesMockApi {
  const mockApi: StoreCascadesMockApi = {
    worktrees: {
      create: vi.fn().mockResolvedValue({}),
      remove: vi.fn().mockResolvedValue(undefined),
      forceDeletePreservedBranch: vi.fn().mockResolvedValue({ deleted: true }),
      updateMeta: vi.fn().mockResolvedValue({})
    },
    repos: {
      list: vi.fn().mockResolvedValue([]),
      add: vi.fn().mockResolvedValue({}),
      remove: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue({}),
      pickFolder: vi.fn().mockResolvedValue(null)
    },
    pty: {
      kill: vi.fn().mockResolvedValue(undefined),
      inspectProcess: vi.fn(async (ptyId: string) => ({
        foregroundProcess: 'codex',
        hasChildProcesses: true,
        foregroundObservation: {
          verdict: 'observed',
          source: 'pty-master',
          foregroundKind: 'non-shell',
          processName: 'codex',
          ptyId,
          ptyIncarnationId: `inc-${ptyId}`,
          authorityGeneration: 'test-authority',
          observationEpoch: 1,
          capturedAgeMs: 0
        }
      }))
    },
    runtime: { call: vi.fn() },
    gh: {
      prForBranch: vi.fn().mockResolvedValue(null),
      issue: vi.fn().mockResolvedValue(null)
    },
    settings: {
      get: vi.fn().mockResolvedValue({}),
      getCommitted: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue(undefined)
    },
    runtimeEnvironments: {
      call: vi.fn()
    },
    cache: {
      getGitHub: vi.fn().mockResolvedValue(null),
      setGitHub: vi.fn().mockResolvedValue(undefined)
    }
  }

  // @ts-expect-error -- mock
  globalThis.window = { api: mockApi }
  return mockApi
}
