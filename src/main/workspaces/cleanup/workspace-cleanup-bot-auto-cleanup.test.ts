import {
  DAY_MS,
  NOW,
  OLD_ACTIVITY,
  openDbs,
  git,
  withHiddenExternalCleanupHarness,
  createRealGitRepoAndWorktree,
  makeSummary,
  makePR,
  seedSettledBotWorker,
  metadataWithRemoteLegacyOwner
} from './workspace-cleanup-bot-auto-cleanup.test-fixture'

import { existsSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../shared/bot-types'

import type { Repo } from '../../../shared/repository/repo-types'

import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import {
  getDefaultWorkspaceCleanupRules,
  mergeWorkspaceCleanupRulesInput,
  normalizeRepoWorkspaceCleanupPolicy,
  normalizeWorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BotItemsStore } from '../../bots/items/bot-items-store'
import { BotItemsHost, type BotItemsHostDeps } from '../../bots/items/bot-items-runtime'
import type { BotItemsRemote } from '../../bots/items/bot-items-ops'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { workspaceLifecycleKey } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'
import { listEnabledWorkspaceCleanupRules } from './workspace-cleanup-rules-state'
import { readWorkspaceCleanupRemovalEvidence } from './workspace-cleanup-terminal-activity'
import { peekWorktreeMetaForHost } from '../../persistence/loading-store/worktree-metadata/worktree-identity-metadata'
import { deleteBranchAfterWorktreeRemoval } from '../../git/worktrees/removal/worktree-branch-removal'

describe('bot worktree auto-cleanup policy defaults and opt-out preservation', () => {
  it('enables botWorkspaces by default while keeping all human/general cleanup rules OFF', () => {
    const defaults = getDefaultWorkspaceCleanupRules()
    expect(defaults.botWorkspaces.enabled).toBe(true)
    expect(defaults.merged.enabled).toBe(false)
    expect(defaults.unchanged.enabled).toBe(false)
    expect(defaults.inactive).toEqual({ enabled: false, afterDays: 30, action: 'delete' })
    expect(defaults.automationRuns.enabled).toBe(false)
    expect(defaults.orchestrationWorkers.enabled).toBe(false)
    expect(defaults.keepWhen).toBe('any-local-files')
    expect(defaults.includeHiddenExternalWorktrees).toBe(false)
  })

  it('preserves external cleanup opt-in across old client writes and supports turning it off', () => {
    const enabled = normalizeWorkspaceCleanupRules({ includeHiddenExternalWorktrees: true })
    expect(mergeWorkspaceCleanupRulesInput(enabled, {}).includeHiddenExternalWorktrees).toBe(true)
    expect(
      mergeWorkspaceCleanupRulesInput(enabled, { includeHiddenExternalWorktrees: false })
        .includeHiddenExternalWorktrees
    ).toBe(false)
  })
  it('preserves explicit botWorkspaces opt-out across normalization and 5-rule paired-client writes', () => {
    const optedOut = normalizeWorkspaceCleanupRules({ botWorkspaces: { enabled: false } })
    expect(optedOut.botWorkspaces.enabled).toBe(false)

    const legacyWrite = {
      merged: { enabled: true },
      unchanged: { enabled: false, afterDays: 1 },
      inactive: { enabled: false, afterDays: 30, action: 'archive' as const },
      automationRuns: { enabled: false },
      orchestrationWorkers: { enabled: false },
      keepWhen: 'any-local-files' as const
    }
    const mergedGlobal = mergeWorkspaceCleanupRulesInput(optedOut, legacyWrite)
    expect(mergedGlobal.botWorkspaces.enabled).toBe(false)
    expect(mergedGlobal.merged.enabled).toBe(true)

    const mergedRepo = normalizeRepoWorkspaceCleanupPolicy(
      { mode: 'custom', rules: legacyWrite },
      { mode: 'custom', rules: optedOut }
    )
    expect(mergedRepo).toEqual({
      mode: 'custom',
      rules: {
        ...legacyWrite,
        inactive: { ...legacyWrite.inactive, action: 'delete' },
        botWorkspaces: { enabled: false },
        includeHiddenExternalWorktrees: false
      }
    })

    // Older 5-rule client switching from inherited global opt-out or from 'off' must NOT silently re-enable botWorkspaces.
    const fromGlobalOptOut = normalizeRepoWorkspaceCleanupPolicy(
      { mode: 'custom', rules: legacyWrite },
      undefined,
      optedOut
    )
    expect(fromGlobalOptOut).toEqual({
      mode: 'custom',
      rules: {
        ...legacyWrite,
        inactive: { ...legacyWrite.inactive, action: 'delete' },
        botWorkspaces: { enabled: false },
        includeHiddenExternalWorktrees: false
      }
    })
    const fromOff = normalizeRepoWorkspaceCleanupPolicy(
      { mode: 'custom', rules: legacyWrite },
      { mode: 'off' },
      getDefaultWorkspaceCleanupRules()
    )
    expect(fromOff).toEqual({
      mode: 'custom',
      rules: {
        ...legacyWrite,
        inactive: { ...legacyWrite.inactive, action: 'delete' },
        botWorkspaces: { enabled: false },
        includeHiddenExternalWorktrees: false
      }
    })
  })

  it('allows ignored files and named-branch unpushed commits for botWorkspaces while keeping human rules protected', () => {
    const policy = {
      source: 'global' as const,
      rules: {
        ...getDefaultWorkspaceCleanupRules(),
        merged: { enabled: true },
        keepWhen: 'any-local-files' as const
      },
      inactiveActionSupported: true
    }
    const base = {
      lastActivityAt: OLD_ACTIVITY,
      git: { clean: true, upstreamAhead: 1, upstreamBehind: 0, checkedAt: NOW }
    }
    const check = (
      reasons: ('bot-workspace' | 'merged')[],
      blockers: ('ignored-files' | 'unpushed-commits')[]
    ) => evaluateWorkspaceCleanup({ ...base, reasons, blockers }, policy, NOW)
    expect(check(['bot-workspace'], ['unpushed-commits', 'ignored-files'])).toEqual({
      action: 'delete',
      reason: 'bot-workspace'
    })
    expect(check(['merged'], ['ignored-files'])).toEqual({
      action: 'keep',
      cause: 'ignored-files',
      reason: 'merged'
    })
    expect(check(['merged'], ['unpushed-commits'])).toEqual({
      action: 'keep',
      cause: 'unpushed-commits',
      reason: 'merged'
    })
    // Edits hidden from git status are uncommitted work under every rule and policy.
    const atRiskLocalFiles = {
      count: 1,
      samplePaths: ['a'],
      complete: true,
      trackedEdits: true as const
    }
    expect(
      evaluateWorkspaceCleanup(
        {
          ...base,
          git: { ...base.git, atRiskLocalFiles },
          reasons: ['bot-workspace'],
          blockers: ['ignored-files']
        },
        { ...policy, rules: getDefaultWorkspaceCleanupRules() },
        NOW
      )
    ).toEqual({ action: 'keep', cause: 'uncommitted-changes', reason: 'bot-workspace' })
  })
})

describe('dedicated bot worktree qualification and human-only fast path', () => {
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

  it('qualifies clean no-change and closed-pushed bot workers while excluding human and handed-over worktrees', async () => {
    const cleanNoChange = createRealGitRepoAndWorktree({ branch: 'bot/clean' })
    const closedPushed = createRealGitRepoAndWorktree({
      branch: 'bot/closed-pr',
      commitFeature: true,
      pushToRemote: true
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
    const bot = { id: 'bot-1', folderWorkspaceId: 'fw-bot-1' } as Bot
    const db = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => db.close() })
    seedSettledBotWorker(db, 'disp-clean', cleanNoChange.worktreeId)
    seedSettledBotWorker(db, 'disp-closed', closedPushed.worktreeId)

    const prCache = {
      'repo-1::bot/closed-pr': {
        data: makePR({ number: 77, state: 'closed', url: 'https://github.com/org/repo/pull/77' }),
        fetchedAt: NOW
      }
    }
    const evalCase = async (
      repo: Repo,
      worktreeId: string,
      path: string,
      branch: string,
      handedOver = false
    ) => {
      const store = partialRuntimeStore({
        getProjects: () => [],
        getRepos: () => [repo],
        getBots: () => [bot],
        getGitHubCache: () => ({ pr: prCache, issue: {} }),
        getAllWorkspaceLineage: () =>
          handedOver
            ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
              ({
                [worktreeWorkspaceKey(worktreeId)]: {
                  childWorkspaceKey: worktreeWorkspaceKey(worktreeId),
                  parentWorkspaceKey: folderWorkspaceKey(bot.folderWorkspaceId),
                  capture: { source: 'bot-hand-over', confidence: 'explicit' },
                  origin: 'user',
                  createdAt: 0
                }
              } as unknown as ReturnType<NonNullable<RuntimeStore['getAllWorkspaceLineage']>>)
            : {}
      })
      const workspaces = await collectWorkspaceCleanupWorkspaces({
        store,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        runtime: {
          parts: {
            commands: { hostPRCache: null },
            overview: {
              getWorktreePs: async () => ({
                truncated: false,
                worktrees: [makeSummary({ worktreeId, repoId: repo.id, path, branch })]
              })
            }
          },
          getExistingOrchestrationDb: () => db
        } as unknown as OrcaRuntimeService,
        globalRules: getDefaultWorkspaceCleanupRules(),
        now: NOW,
        readPairedFolderChildren: async () => ({ complete: true, children: [] })
      })
      return evaluateWorkspaceCleanup(
        { ...workspaces[0]!.input, lastActivityAt: OLD_ACTIVITY },
        workspaces[0]!.policy,
        NOW
      )
    }

    expect(
      await evalCase(
        cleanNoChange.repo,
        cleanNoChange.worktreeId,
        cleanNoChange.worktreePath,
        'refs/heads/bot/clean'
      )
    ).toEqual({ action: 'delete', reason: 'bot-workspace' })
    expect(
      await evalCase(
        closedPushed.repo,
        closedPushed.worktreeId,
        closedPushed.worktreePath,
        'refs/heads/bot/closed-pr'
      )
    ).toEqual({ action: 'delete', reason: 'bot-workspace' })
    expect(
      await evalCase(
        cleanNoChange.repo,
        cleanNoChange.worktreeId,
        cleanNoChange.worktreePath,
        'refs/heads/bot/clean',
        true
      )
    ).toEqual({ action: 'keep', cause: 'no-rule-matched' })
  })

  it('removes 8-day settled unmerged and ignored-only bot worktrees while keeping branches, detached commits, edits, and late recheck mutations', async () => {
    const settled = createRealGitRepoAndWorktree({ branch: 'bot/settled', commitFeature: true })
    const settledHead = git(settled.worktreePath, ['rev-parse', 'HEAD'])
    const detached = createRealGitRepoAndWorktree({ branch: 'bot/detached', commitFeature: true })
    git(detached.worktreePath, ['checkout', '--detach', 'HEAD'])
    git(detached.repo.path, ['branch', '-D', 'bot/detached'])
    const tracked = createRealGitRepoAndWorktree({ branch: 'bot/tracked', commitFeature: true })
    writeFileSync(join(tracked.worktreePath, 'feature.txt'), 'unsaved edit\n')
    const untracked = createRealGitRepoAndWorktree({ branch: 'bot/untracked', commitFeature: true })
    writeFileSync(join(untracked.worktreePath, 'draft.txt'), 'untracked\n')
    const ignoredOnly = createRealGitRepoAndWorktree({ branch: 'bot/ignored' })
    writeFileSync(join(ignoredOnly.repo.path, '.gitignore'), '.env\n')
    git(ignoredOnly.repo.path, ['add', '.gitignore'])
    git(ignoredOnly.repo.path, ['commit', '-m', 'ignore env'])
    git(ignoredOnly.worktreePath, ['merge', '--ff-only', 'main'])
    writeFileSync(join(ignoredOnly.worktreePath, '.env'), 'LOCAL_ONLY=1\n')
    const settledBase = 2_000_000_000_000
    const [now6d, now8d] = [settledBase + 6 * DAY_MS, settledBase + 8 * DAY_MS]
    const db = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => db.close() })
    let dispatchSeq = 0
    const collectOne = async (
      wt: ReturnType<typeof createRealGitRepoAndWorktree>,
      branch: string,
      now: number,
      forbidRemove = false
    ) => {
      seedSettledBotWorker(db, `disp-settled-${++dispatchSeq}`, wt.worktreeId)
      const summary = {
        ...makeSummary({
          worktreeId: wt.worktreeId,
          repoId: wt.repo.id,
          path: wt.worktreePath,
          branch
        }),
        createdAt: OLD_ACTIVITY - 60_000,
        lastActivityAt: settledBase
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides only lastActivityAt.
      const meta = { lastActivityAt: settledBase } as unknown as WorktreeMeta
      const store = partialRuntimeStore({
        getProjects: () => [],
        getRepos: () => [wt.repo],
        getWorktreeMeta: () => meta
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of host services exercised by cleanup.
      const runtime = {
        parts: {
          queries: { listTerminals: async () => ({ terminals: [], truncated: false }) },
          commands: { hostPRCache: null },
          overview: { getWorktreePs: async () => ({ truncated: false, worktrees: [summary] }) }
        },
        getExistingOrchestrationDb: () => db,
        listConnectedClientSessions: () => [],
        getLocalProvider: () => ({ listProcesses: async () => [] }),
        workspaceLifecycle: new WorkspaceLifecycleQueue(),
        removeManagedWorktree: async () => {
          if (forbidRemove) {
            throw new Error('must not remove after mutation')
          }
          git(wt.repo.path, ['worktree', 'remove', wt.worktreePath])
          return branch
            ? deleteBranchAfterWorktreeRemoval(
                wt.repo.path,
                branch.replace(/^refs\/heads\//, ''),
                settledHead,
                {}
              )
            : {}
        }
      } as unknown as OrcaRuntimeService
      const [workspace] = await collectWorkspaceCleanupWorkspaces({
        store,
        runtime,
        globalRules: getDefaultWorkspaceCleanupRules(),
        now,
        readPairedFolderChildren: async () => ({ complete: true, children: [] })
      })
      return { workspace: workspace!, store, runtime }
    }
    const evalAt = (entry: Awaited<ReturnType<typeof collectOne>>, now: number) =>
      evaluateWorkspaceCleanup(entry.workspace.input, entry.workspace.policy, now)
    const removeOne = (entry: Awaited<ReturnType<typeof collectOne>>) =>
      removeWorkspacesForCleanup({
        runtime: entry.runtime,
        store: entry.store,
        globalRules: getDefaultWorkspaceCleanupRules,
        now: () => now8d,
        removals: [
          { workspace: entry.workspace, ref: entry.workspace.ref, reason: 'bot-workspace' }
        ]
      }).then((rows) => rows[0]!.outcome)

    const kept = { action: 'keep', cause: 'no-rule-matched' }
    const deleted = { action: 'delete', reason: 'bot-workspace' }
    // Unmerged named-branch bot worktree: kept at 6d, removed at 8d with branch preserved.
    expect(evalAt(await collectOne(settled, 'refs/heads/bot/settled', now6d), now6d)).toEqual(kept)
    const at8d = await collectOne(settled, 'refs/heads/bot/settled', now8d)
    expect(at8d.workspace.input.blockers).toContain('unpushed-commits')
    expect(evalAt(at8d, now8d)).toEqual(deleted)
    expect(await removeOne(at8d)).toEqual({
      outcome: 'removed',
      reason: 'bot-workspace',
      branchKept: 'bot/settled'
    })
    expect(existsSync(settled.worktreePath)).toBe(false)
    expect(git(settled.repo.path, ['rev-parse', '--verify', 'refs/heads/bot/settled'])).toBe(
      settledHead
    )

    // Detached unpushed, tracked edit, and untracked file stay kept at 8d.
    for (const [wt, branch] of [
      [detached, ''],
      [tracked, 'refs/heads/bot/tracked'],
      [untracked, 'refs/heads/bot/untracked']
    ] as const) {
      expect(evalAt(await collectOne(wt, branch, now8d), now8d)).toEqual(kept)
    }

    // Ignored-only bot worktree triggers ignored-files yet is removed under default policy.
    const ignored = await collectOne(ignoredOnly, 'refs/heads/bot/ignored', now8d)
    expect(ignored.workspace.input.blockers).toContain('ignored-files')
    expect(await removeOne(ignored)).toEqual({ outcome: 'removed', reason: 'bot-workspace' })
    expect(existsSync(ignoredOnly.worktreePath)).toBe(false)

    // Recheck catches both late edits and late HEAD detachment (even with a stale summary branch).
    for (const [mutation, mutate] of [
      ['dirty', (p: string) => writeFileSync(join(p, 'feature.txt'), 'late edit\n')],
      ['detach', (p: string) => git(p, ['checkout', '--detach', 'HEAD'])]
    ] as const) {
      const wt = createRealGitRepoAndWorktree({
        branch: `bot/recheck-${mutation}`,
        commitFeature: true
      })
      const entry = await collectOne(wt, `refs/heads/bot/recheck-${mutation}`, now8d, true)
      expect(evalAt(entry, now8d)).toEqual(deleted)
      mutate(wt.worktreePath)
      expect(await removeOne(entry)).toEqual({
        outcome: 'kept',
        keepCause: 'no-rule-matched',
        keptOnRecheck: true
      })
      expect(existsSync(wt.worktreePath)).toBe(true)
    }
  })

  it.each([
    { change: 'active dispatch', outcome: 'kept' },
    { change: 'item on a newly bound dispatch', outcome: 'kept' },
    { change: 'pending question', outcome: 'kept' },
    { change: 'pending question after switching rules', outcome: 'kept' },
    { change: 'pending question with a general rule', outcome: 'kept' },
    { change: 'pending question while deletion waits for sleep', outcome: 'kept' },
    { change: 'worker attaches to a general candidate while queued', outcome: 'kept' },
    { change: 'item attaches after the final item snapshot', outcome: 'kept' },
    {
      change: 'an automation item on a local worktree with a same-ID remote twin',
      outcome: 'kept'
    },
    { change: 'cleanup stops while deletion waits for sleep', outcome: 'failed' },
    { change: 'no change', outcome: 'removed' }
  ])('rechecks bot work before removal with $change', async ({ change, outcome }) => {
    const { repo, worktreeId, worktreePath } = createRealGitRepoAndWorktree()
    const db = new OrchestrationDb(':memory:')
    openDbs.push({ close: () => db.close() })
    const items = BotItemsStore.open(':memory:')
    openDbs.push({ close: () => items.dispose() })
    const generalCandidate = change === 'worker attaches to a general candidate while queued'
    const itemOnNewDispatch = change === 'item on a newly bound dispatch'
    const lateItem = change === 'item attaches after the final item snapshot'
    const sameIdRemoteTwin =
      change === 'an automation item on a local worktree with a same-ID remote twin'
    if (!generalCandidate && !sameIdRemoteTwin) {
      seedSettledBotWorker(db, 'finished', worktreeId)
    }

    const summary = makeSummary({
      worktreeId,
      repoId: repo.id,
      path: worktreePath,
      branch: 'refs/heads/bot/task-1'
    })
    const metadata = sameIdRemoteTwin
      ? { state: metadataWithRemoteLegacyOwner(repo, worktreeId) }
      : null
    let duringGitScan: (() => void) | undefined
    const store = partialRuntimeStore({
      getProjects: () => [],
      getProjectGroups: () => [],
      getRepos: () => [repo],
      getWorktreeMeta: (id) => metadata?.state.worktreeMeta[id],
      peekWorktreeMetaForHost: (id, hostId) =>
        metadata ? peekWorktreeMetaForHost(metadata, id, hostId) : undefined,
      getWorktreeMetaForHost: (id, hostId) => {
        if (id === worktreeId) {
          const attach = duringGitScan
          duringGitScan = undefined
          attach?.()
        }
        return metadata ? peekWorktreeMetaForHost(metadata, id, hostId) : undefined
      }
    })
    const switchRules = change === 'pending question after switching rules'
    const useGeneralRule =
      generalCandidate || sameIdRemoteTwin || change === 'pending question with a general rule'
    const now = () => NOW + (switchRules || useGeneralRule ? 2 * 24 * 60 * 60 * 1000 : 0)
    const generalRules = {
      ...getDefaultWorkspaceCleanupRules(),
      botWorkspaces: { enabled: false },
      unchanged: { enabled: true, afterDays: 1 }
    }
    const addQuestion = () => {
      db.db
        .prepare(`INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle)
                    VALUES ('new-question', 'run-1', 'finished', 'worker:finished')`)
        .run()
    }
    const queue = new WorkspaceLifecycleQueue()
    const queueKey = workspaceLifecycleKey(LOCAL_EXECUTION_HOST_ID, worktreeId)
    const addWorker = () => {
      db.db
        .prepare(`INSERT INTO worker_dispatches (dispatch_id, state, worktree_id)
                  VALUES ('active', 'ready', ?)`)
        .run(worktreeId)
    }
    const itemActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const
    const itemInput = (
      kind: 'dispatch' | 'automation',
      ref: string
    ): Parameters<BotItemsStore['add']>[0] => ({
      ownerBotId: itemActor.botId,
      chatId: itemActor.chatId,
      source: { kind: 'home', title: 'Home' },
      title: 'New work',
      status: 'working',
      links: [{ kind, ref }]
    })
    const makeRemote: BotItemsHostDeps['db']['items'] = (_path, around = (_op, run) => run()) => {
      const methods: Pick<BotItemsRemote, 'add' | 'activeCleanupHolds'> = {
        add: (...args) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host's wrapper forwards the typed store result.
          return around('add', async () => items.add(...args), args) as ReturnType<
            BotItemsRemote['add']
          >
        },
        activeCleanupHolds: async (query) => {
          const snapshot = items.activeCleanupHolds(query)
          if (lateItem && queue.hints()[queueKey]?.kind === 'delete') {
            await remote.add(itemInput('dispatch', 'finished'), itemActor)
          }
          return snapshot
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup uses only these two worker operations.
      return methods as BotItemsRemote
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test uses the host only to read and write Bot Items.
    const itemHost = new BotItemsHost({
      db: { items: makeRemote },
      workRuntime: {}
    } as BotItemsHostDeps)
    const remote = itemHost.store(false)
    const stop = new AbortController()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies the host services used by cleanup.
    const runtime = {
      parts: {
        queries: { listTerminals: async () => ({ terminals: [], truncated: false }) },
        commands: { hostPRCache: null },
        overview: { getWorktreePs: async () => ({ truncated: false, worktrees: [summary] }) }
      },
      listRepos: () => [repo],
      getExistingOrchestrationDb: () => db,
      botItems: itemHost,
      listConnectedClientSessions: () => [],
      getLocalProvider: () => ({ listProcesses: async () => [] }),
      workspaceLifecycle: queue,
      removeManagedWorktree: async () => {
        git(repo.path, ['worktree', 'remove', worktreePath])
        return {}
      }
    } as unknown as OrcaRuntimeService
    const [workspace] = await collectWorkspaceCleanupWorkspaces({
      runtime,
      store,
      globalRules: useGeneralRule ? generalRules : getDefaultWorkspaceCleanupRules(),
      now: now()
    })
    const reason = useGeneralRule ? 'unchanged' : 'bot-workspace'
    expect(evaluateWorkspaceCleanup(workspace.input, workspace.policy, now())).toEqual({
      action: 'delete',
      reason
    })
    const releaseSleep = Promise.withResolvers<void>()
    const stopWhileQueued = change === 'cleanup stops while deletion waits for sleep'
    let itemWrite: ReturnType<BotItemsStore['add']> | undefined
    const sleep =
      stopWhileQueued ||
      generalCandidate ||
      sameIdRemoteTwin ||
      change === 'pending question while deletion waits for sleep'
        ? queue.submit(queueKey, { kind: 'sleep', run: () => releaseSleep.promise })
        : undefined
    const unsubscribe = sleep
      ? queue.revision.onChange(() => {
          if (queue.hints()[queueKey]?.kind === 'delete') {
            unsubscribe?.()
            try {
              if (stopWhileQueued) {
                stop.abort()
              } else if (generalCandidate) {
                addWorker()
              } else if (sameIdRemoteTwin) {
                itemWrite = items.add(itemInput('automation', 'local-automation'), itemActor)
              } else {
                addQuestion()
              }
            } finally {
              releaseSleep.resolve()
            }
          }
        })
      : undefined
    // The scan reaches the host metadata reader after Git lists the checkout.
    duringGitScan = () => {
      if (change === 'active dispatch') {
        addWorker()
      } else if (itemOnNewDispatch) {
        seedSettledBotWorker(db, 'linked', worktreeId)
        itemWrite = items.add(itemInput('dispatch', 'linked'), itemActor)
      } else if (
        change === 'pending question' ||
        switchRules ||
        change === 'pending question with a general rule'
      ) {
        addQuestion()
      }
    }
    try {
      const [result] = await removeWorkspacesForCleanup({
        runtime,
        store,
        globalRules: () =>
          switchRules || useGeneralRule ? generalRules : getDefaultWorkspaceCleanupRules(),
        now,
        removals: [{ workspace, ref: workspace.ref, reason }],
        signal: stop.signal
      })
      if (itemOnNewDispatch || sameIdRemoteTwin) {
        expect(itemWrite?.created).toBe(true)
      }
      expect(result.outcome).toEqual(
        outcome === 'kept'
          ? {
              outcome,
              keepCause: lateItem ? 'bot-storage-unverified' : 'bot-work-active',
              keptOnRecheck: true
            }
          : outcome === 'failed'
            ? { outcome, error: 'Cleanup stopped before removing this workspace.' }
            : { outcome, reason }
      )
      expect(existsSync(worktreePath)).toBe(outcome !== 'removed')
    } finally {
      unsubscribe?.()
      releaseSleep.resolve()
      await sleep
      duringGitScan = undefined
    }
  })
})
