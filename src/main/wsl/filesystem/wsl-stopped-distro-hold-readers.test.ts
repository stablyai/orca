import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GateModule from '../discovery/wsl-background-distro-gate'

const reads = vi.hoisted((): { count: number } => ({ count: 0 }))

// Only the running read is faked; the gate, its hold and each reader's own code are real.
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof GateModule>()),
  readWslDistroRunningState: async () => {
    reads.count += 1
    return 'stopped'
  }
}))

import { resetWslStoppedDistroHoldsForTests } from './wsl-stopped-distro-hold'
import { splitStoppedWslDistroRoots } from '../../skills/discovery/skill-discovery-stopped-wsl-roots'
import { inspectWorkspaceHooks } from '../../workspace-hooks/workspace-hook-inspection'
import { resolveWorkspacePortProbesWithRealpath } from '../../ports/workspace-port-probe-realpath'
import { RuntimeFileReads } from '../../runtime/files/file-reads'
import type { ResolvedRuntimeFileWorktree } from '../../runtime/files/file-target'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'

const platform = process.platform
// Module-wide gate state outlives a test's fake clock: each test asks about its own distro.
let distroId = 0
let repoPath = ''

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'win32' })
  reads.count = 0
  resetWslStoppedDistroHoldsForTests()
  repoPath = `\\\\wsl.localhost\\Readers${++distroId}\\home\\me\\repo`
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.useRealTimers()
})

describe('passive readers of a stopped bridge project, refocused every 3 s for a minute', () => {
  it('refuses a sourced file before preview path resolution can wake the distro', async () => {
    const files = new RuntimeFileReads({
      requireStore: () => partialRuntimeStore({}),
      resolveRuntimeFileTarget: async () => ({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: path resolution only needs the workspace id and root.
        worktree: { id: 'wt', path: repoPath } as ResolvedRuntimeFileWorktree,
        executionHostId: 'local'
      })
    })
    const params = {
      worktree: 'id:wt',
      relativePath: 'env.sh',
      entryRelativePath: 'env.sh',
      implicitRootRelativePath: null,
      authorizedRootRelativePaths: []
    }
    const stopped = { code: 'WSL_DISTRO_STOPPED' }
    await expect(files.readDocPreviewFile(params)).rejects.toMatchObject(stopped)
    await expect(
      files.readDocPreviewChunk({ ...params, offset: 0, length: 10 })
    ).rejects.toMatchObject(stopped)
    await expect(
      files.readDocPreviewFile({ ...params, entryRelativePath: 'other.sh', wakeWslDistro: true })
    ).rejects.toMatchObject(stopped)
  })

  it('skill discovery with repo roots makes one gate read', async () => {
    const root = {
      id: 'repo-skills',
      label: 'Repo repo',
      path: `${repoPath}\\.claude\\skills`,
      sourceKind: 'repo' as const,
      providers: [],
      owner: null
    }
    for (let i = 0; i < 20; i += 1) {
      const { unavailable } = await splitStoppedWslDistroRoots([root])
      expect(unavailable).toEqual([root])
      vi.advanceTimersByTime(3_000)
    }
    expect(reads.count).toBe(1)
  })

  it("the setup-script prompt's background hooks check makes one gate read", async () => {
    for (let i = 0; i < 20; i += 1) {
      const result = await inspectWorkspaceHooks({ path: repoPath, kind: 'git' }, true)
      expect(result).toMatchObject({ status: 'error', unavailable: 'wsl-distro-stopped' })
      vi.advanceTimersByTime(3_000)
    }
    expect(reads.count).toBe(1)
  })

  it("the port scan's worktree realpath makes one gate read", async () => {
    const worktree = { id: 'wt', repoId: 'repo', displayName: 'repo', path: repoPath }
    for (let i = 0; i < 20; i += 1) {
      const scan = resolveWorkspacePortProbesWithRealpath(
        [worktree],
        () => [],
        (path) => path
      )
      await vi.advanceTimersByTimeAsync(0)
      await scan
      vi.advanceTimersByTime(3_000)
    }
    expect(reads.count).toBe(1)
  })
})
