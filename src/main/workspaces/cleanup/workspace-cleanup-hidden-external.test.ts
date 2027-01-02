import { existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { lastKnownWslMappedDrives } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listEnabledWorkspaceCleanupRules } from './workspace-cleanup-rules-state'
import { readWorkspaceCleanupRemovalEvidence } from './workspace-cleanup-terminal-activity'
import {
  createRealGitRepoAndWorktree,
  git,
  withHiddenExternalCleanupHarness
} from './workspace-cleanup-bot-auto-cleanup.test-fixture'

// Unanswered, a temp folder's drive other than C: may lead into a stopped WSL distro, and cleanup keeps it.
lastKnownWslMappedDrives.set(tmpdir().charAt(0).toUpperCase(), {
  share: null,
  at: 0,
  lookup: 'read'
})

describe('hidden external worktree cleanup', () => {
  installRealWorkerThreadChildProcesses()

  it('includes hidden external worktrees consistently while keeping hidden agent-scratch excluded and visible worktrees unchanged', async () => {
    const clean = createRealGitRepoAndWorktree({ branch: 'external-clean' })
    const dirty = join(clean.worktreePath, '..', 'external-dirty')
    const scratch = join(clean.repo.path, '.claude', 'worktrees', 'scratch-clean')
    const workspaceDir = join(clean.worktreePath, '..', 'orca-workspaces')
    const visibleManaged = join(workspaceDir, 'app', 'managed-clean')
    git(clean.repo.path, ['worktree', 'add', '-b', 'external-dirty', dirty, 'main'])
    writeFileSync(join(dirty, 'README.md'), 'local change\n')
    git(clean.repo.path, ['worktree', 'add', '-b', 'agent-scratch-clean', scratch, 'main'])
    git(clean.repo.path, ['worktree', 'add', '-b', 'managed-clean', visibleManaged, 'main'])
    const customRepoRules = {
      ...getDefaultWorkspaceCleanupRules(),
      botWorkspaces: { enabled: false },
      inactive: { enabled: true, afterDays: 14, action: 'delete' as const },
      includeHiddenExternalWorktrees: false
    }
    const repo: Repo = {
      ...clean.repo,
      externalWorktreeVisibility: 'hide',
      externalWorktreeVisibilityLegacy: false,
      workspaceCleanupPolicy: { mode: 'custom', rules: customRepoRules }
    }
    const globalRules = {
      ...getDefaultWorkspaceCleanupRules(),
      botWorkspaces: { enabled: false },
      includeHiddenExternalWorktrees: false
    }
    const managedId = `${repo.id}::${visibleManaged}`
    const scratchId = `${repo.id}::${scratch}`
    await withHiddenExternalCleanupHarness(
      {
        repo,
        workspaceDir,
        globalRules,
        historyPrefix: 'orca-cleanup-preview-',
        initialMeta: [
          [
            managedId,
            mergeWorktreeMetaForWrite(undefined, {
              hostId: LOCAL_EXECUTION_HOST_ID,
              orcaCreatedAt: 1,
              createdAt: 1
            })
          ]
        ]
      },
      async ({ store, runtime, runner }) => {
        const byPath = (preview: Awaited<ReturnType<typeof runner.preview>>) =>
          Object.fromEntries(preview.rows.map((row) => [row.path, row.evaluation]))
        const off = byPath(await runner.preview())
        expect(off[clean.worktreePath]).toBeUndefined()
        expect(off[dirty]).toBeUndefined()
        expect(off[scratch]).toBeUndefined()
        expect(off[visibleManaged]).toEqual({ action: 'delete', reason: 'inactive' })

        const on = byPath(
          await runner.preview({ ...globalRules, includeHiddenExternalWorktrees: true })
        )
        expect(on[clean.worktreePath]).toEqual({ action: 'delete', reason: 'inactive' })
        expect(on[dirty]).toEqual({
          action: 'keep',
          cause: 'uncommitted-changes',
          reason: 'inactive'
        })
        expect(on[scratch]).toBeUndefined()
        expect(on[visibleManaged]).toEqual({ action: 'delete', reason: 'inactive' })

        // Fresh pre-removal evidence read enforces the exact same external-only rule.
        expect(
          await readWorkspaceCleanupRemovalEvidence(
            runtime,
            runtime.parts.overview,
            clean.worktreeId,
            true
          )
        ).not.toBeNull()
        expect(
          await readWorkspaceCleanupRemovalEvidence(
            runtime,
            runtime.parts.overview,
            scratchId,
            true
          )
        ).toBeNull()

        const sidebar = await runtime.parts.overview.getWorktreePs()
        expect(sidebar.worktrees.map((row) => row.path)).not.toContain(clean.worktreePath)
        expect(sidebar.worktrees.map((row) => row.path)).not.toContain(scratch)
        expect(sidebar.worktrees.map((row) => row.path)).toContain(visibleManaged)

        const enabledBefore = listEnabledWorkspaceCleanupRules(store)
        globalRules.includeHiddenExternalWorktrees = true
        const enabledAfter = listEnabledWorkspaceCleanupRules(store)
        expect([...enabledAfter].some((entry) => !enabledBefore.has(entry))).toBe(true)

        runner.start()
        const run = await runner.runNow('run-now')
        const removedExternal = run.rows.find((row) => row.path === clean.worktreePath)
        expect(removedExternal, removedExternal?.error).toMatchObject({
          outcome: 'removed',
          reason: 'inactive'
        })
        const removedManaged = run.rows.find((row) => row.path === visibleManaged)
        expect(removedManaged, removedManaged?.error).toMatchObject({
          outcome: 'removed',
          reason: 'inactive'
        })
        expect(run.rows.find((row) => row.path === scratch)).toBeUndefined()
        expect(existsSync(clean.worktreePath)).toBe(false)
        expect(existsSync(visibleManaged)).toBe(false)
        expect(existsSync(join(dirty, 'README.md'))).toBe(true)
        expect(existsSync(scratch)).toBe(true)
      }
    )
  })

  it('excludes forgotten external worktrees from preview, runNow, and removal evidence even when includeHiddenExternalWorktrees is enabled', async () => {
    const clean = createRealGitRepoAndWorktree({ branch: 'external-clean' })
    const forgotten = join(clean.worktreePath, '..', 'external-forgotten')
    const workspaceDir = join(clean.worktreePath, '..', 'orca-workspaces')
    git(clean.repo.path, ['worktree', 'add', '-b', 'external-forgotten', forgotten, 'main'])
    const repoRules = {
      ...getDefaultWorkspaceCleanupRules(),
      botWorkspaces: { enabled: false },
      inactive: { enabled: true, afterDays: 14, action: 'delete' as const },
      includeHiddenExternalWorktrees: false
    }
    const repo: Repo = {
      ...clean.repo,
      externalWorktreeVisibility: 'hide',
      externalWorktreeVisibilityLegacy: false,
      forgottenWorktreePaths: [forgotten],
      workspaceCleanupPolicy: { mode: 'custom', rules: repoRules }
    }
    const globalRules = {
      ...getDefaultWorkspaceCleanupRules(),
      botWorkspaces: { enabled: false },
      includeHiddenExternalWorktrees: true
    }
    const forgottenId = `${repo.id}::${forgotten}`
    await withHiddenExternalCleanupHarness(
      { repo, workspaceDir, globalRules, historyPrefix: 'orca-cleanup-forgotten-' },
      async ({ runtime, runner }) => {
        const preview = await runner.preview(globalRules)
        const byPath = Object.fromEntries(preview.rows.map((row) => [row.path, row.evaluation]))
        expect(byPath[clean.worktreePath]).toEqual({ action: 'delete', reason: 'inactive' })
        expect(byPath[forgotten]).toBeUndefined()

        expect(
          await readWorkspaceCleanupRemovalEvidence(
            runtime,
            runtime.parts.overview,
            clean.worktreeId,
            true
          )
        ).not.toBeNull()
        expect(
          await readWorkspaceCleanupRemovalEvidence(
            runtime,
            runtime.parts.overview,
            forgottenId,
            true
          )
        ).toBeNull()

        runner.start()
        const run = await runner.runNow('run-now')
        const removedExternal = run.rows.find((row) => row.path === clean.worktreePath)
        expect(removedExternal, removedExternal?.error).toMatchObject({
          outcome: 'removed',
          reason: 'inactive'
        })
        expect(run.rows.find((row) => row.path === forgotten)).toBeUndefined()
        expect(existsSync(clean.worktreePath)).toBe(false)
        expect(existsSync(forgotten)).toBe(true)
      }
    )
  })
})
