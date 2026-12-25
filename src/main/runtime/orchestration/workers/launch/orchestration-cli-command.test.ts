import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'

function toldPath(
  worktreeId: string,
  host: { connectionId?: string; isWsl?: boolean } = {},
  store: RuntimeStore | null = null
): string | undefined {
  const runtime = new OrcaRuntimeService(store)
  runtime.registerPty('pty-1', worktreeId, host.connectionId ?? null, undefined, host.isWsl)
  runtime.registerPreAllocatedHandleForPty('pty-1', 'term_worker')
  return runtime.getTerminalOrchestrationCliTarget('term_worker').worktreePath
}

describe('the workspace path a dispatched worker is told', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['native', 'repo::C:\\src\\app', { isWsl: false }, 'C:\\src\\app'],
    ['WSL', 'repo::\\\\wsl.localhost\\Ubuntu\\home\\me\\app', { isWsl: true }, '/home/me/app'],
    ['WSL on a Windows drive', 'repo::C:\\src\\app', { isWsl: true }, '/mnt/c/src/app'],
    ['SSH', 'repo::/srv/app', { connectionId: 'ssh-1' }, '/srv/app']
  ])('is spelled for a %s terminal on Windows', (_host, worktreeId, host, expected) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

    expect(toldPath(worktreeId, host)).toBe(expected)
  })

  it.each([
    [
      'folder project',
      'repo::/Users/me/original::workspace:11111111-1111-4111-8111-111111111111',
      '/ws/task-2'
    ],
    ['git project', 'repo::/ws/task-1/app', '/ws/task-1']
  ])("is a %s's Task Folder, where its terminal starts", (_project, worktreeId, taskFolderRoot) => {
    const store = {
      getRepos: () => [],
      peekWorktreeMetaForHost: (id: string, hostId: string) =>
        id === worktreeId && hostId === 'local' ? { taskFolderRoot } : undefined
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the path lookup reads only these store members.
    expect(toldPath(worktreeId, {}, store as never)).toBe(taskFolderRoot)
  })
})
