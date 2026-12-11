import { describe, expect, it, vi } from 'vitest'
import type * as UncAccessGate from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type { IpcHandleListener } from '../../lazy-ipc-handle-group'
import { registerFilesystemGitModelDiscoveryHandlers } from './filesystem-git-model-discovery-handlers'
import { resolveModelDiscoveryLocalPath } from './filesystem-source-control-ai-targets'

// Ubuntu is stopped; a path in its share touches it.
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof UncAccessGate>()
  return {
    ...actual,
    assertWslUncPathRunning: vi.fn(async (path: string) => {
      if (path.toLowerCase().startsWith('\\\\wsl.localhost\\ubuntu\\')) {
        throw new actual.WslDistroStoppedError('Ubuntu')
      }
    })
  }
})
vi.mock('./filesystem-source-control-ai-targets', () => ({
  // Realpaths the root over 9P: this alone would boot the distro.
  resolveModelDiscoveryLocalPath: vi.fn(async (_store: unknown, path: string) => path),
  getLocalAgentRuntimeTarget: () => ({ runtime: 'host' })
}))
vi.mock('../../worktrees/local-worktree-runtime-options', () => ({
  getLocalGitOptionsForRegisteredWorktree: () => ({})
}))

describe('picker model discovery for a project in a stopped WSL distro', () => {
  it('answers a failure before resolving (realpathing) the project path', async () => {
    const handlers = new Map<string, IpcHandleListener>()
    registerFilesystemGitModelDiscoveryHandlers(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused discovery reads only agentCmdOverrides.
      {
        store: { getSettings: () => ({ agentCmdOverrides: {} }) }
      } as unknown as FilesystemHandlerContext,
      { handle: (channel, listener) => handlers.set(channel, listener) }
    )

    const result = await handlers.get('git:discoverCommitMessageModels')?.(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler ignores its event.
      {} as never,
      { agentId: 'opencode2', worktreePath: '\\\\wsl.localhost\\Ubuntu\\home\\qa\\src\\proj' }
    )

    expect(result).toMatchObject({ success: false })
    expect(resolveModelDiscoveryLocalPath).not.toHaveBeenCalled()
  })
})
