import { vi } from 'vitest'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'

export function mockWorkerWorkspaceStore(
  runtime: Pick<OrcaRuntimeService, 'requireStore'>,
  settings: Partial<ReturnType<RuntimeStore['getSettings']>> = {}
): void {
  vi.spyOn(runtime, 'requireStore').mockReturnValue({
    getRepos: () => [],
    getRepo: () => undefined,
    addRepo: vi.fn(),
    updateRepo: vi.fn(),
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: vi.fn(),
    removeWorktreeMeta: vi.fn(),
    getGitHubCache: vi.fn(),
    getSettings: () => ({
      workspaceDir: '/workspaces',
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: 'none',
      branchPrefixCustom: '',
      ...settings
    })
  })
}
