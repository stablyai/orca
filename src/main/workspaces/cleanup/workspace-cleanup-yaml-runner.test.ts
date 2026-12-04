import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { listEnabledWorkspaceCleanupRules } from './workspace-cleanup-enabled-rules'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('workspace cleanup orca.yaml runtime behavior', () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('fails closed when a repository has invalid orca.yaml even if global rules are enabled', async () => {
    const repoDir = makeTempDir('orca-cleanup-invalid-yaml-')
    writeFileSync(join(repoDir, 'orca.yaml'), 'cleanup:\n  rules: [broken', 'utf-8')
    const repo: Repo = {
      id: 'repo-invalid-yaml',
      path: repoDir,
      displayName: 'invalid-yaml',
      badgeColor: '#000',
      addedAt: 0
    }
    const defaults = getDefaultWorkspaceCleanupRules()
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getSettings: () => ({
        workspaceCleanupPolicy: {
          ...defaults,
          merged: { enabled: true },
          botWorkspaces: { enabled: true }
        }
      })
    })

    const enabled = await listEnabledWorkspaceCleanupRules(store)
    expect([...enabled]).toEqual([])
  })

  it('picks up newly enabled cleanup.rules in orca.yaml without restarting the runner', async () => {
    const repoDir = makeTempDir('orca-cleanup-dynamic-yaml-')
    const historyDir = makeTempDir('orca-cleanup-history-')
    const repo: Repo = {
      id: 'repo-dynamic-yaml',
      path: repoDir,
      displayName: 'dynamic-yaml',
      badgeColor: '#000',
      addedAt: 0
    }
    const defaults = getDefaultWorkspaceCleanupRules()
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getSettings: () => ({
        workspaceCleanupPolicy: {
          ...defaults,
          botWorkspaces: { enabled: false }
        }
      }),
      getGitHubCache: () => ({ pr: {}, issue: {} })
    })
    const getWorktreePsSpy = vi.fn(async () => ({ truncated: false, worktrees: [], totalCount: 0 }))
    const runtimeStub: Pick<
      OrcaRuntimeService,
      | 'onClientEvent'
      | 'getWorktreePs'
      | 'getExistingOrchestrationDb'
      | 'listHostPRCacheWorktrees'
      | 'getRepoPRForBranch'
      | 'notifyWorkspaceCleanupRunFinished'
    > = {
      onClientEvent: () => () => {},
      getWorktreePs: getWorktreePsSpy,
      getExistingOrchestrationDb: () => null,
      listHostPRCacheWorktrees: async () => ({ worktrees: [], repos: [] }),
      getRepoPRForBranch: vi.fn(),
      notifyWorkspaceCleanupRunFinished: vi.fn()
    }
    const runner = new WorkspaceCleanupRunner({
      // @ts-expect-error test double supplies only the runtime methods touched by WorkspaceCleanupRunner
      runtime: runtimeStub,
      store,
      historyDirectory: historyDir
    })
    runner.start()
    try {
      await runner.runNow('cli')
      expect(getWorktreePsSpy).not.toHaveBeenCalled()

      writeFileSync(join(repoDir, 'orca.yaml'), 'cleanup:\n  rules:\n    merged: true\n', 'utf-8')

      await runner.runNow('cli')
      expect(getWorktreePsSpy).toHaveBeenCalledTimes(1)
    } finally {
      runner.stop()
    }
  })
})
