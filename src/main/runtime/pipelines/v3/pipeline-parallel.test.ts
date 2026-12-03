import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type {
  ParallelBranchResult,
  ParallelScope,
  ParallelStageExtension
} from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import type { ResourceClaim } from '../../../../shared/pipelines/v3/pipeline-v3-resource-contracts'
import { getProjectHostSetupForRepo } from '../../../../shared/project/host-setup/project-host-setup-lookup'
import { getRepoMainWorktreeId } from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { stableJson as encode } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { OrcaRuntimeService } from '../../orca-runtime'
import { openPipelineStoreFile } from '../pipeline-store-file'
import {
  partialRuntimeStore,
  storeRepo,
  storeWorktreeMeta
} from '../testing/pipeline-runtime-store.test-fixture'
import { pinParallelInputs } from './pipeline-parallel-inputs'
import { PipelineParallelJournal } from './pipeline-parallel-journal'
import { PipelineParallelStage, blockedParallelBranch } from './pipeline-parallel-stage'
import { parallelAcceptedOutputs, parallelView } from './pipeline-parallel-state'
import { pipelineParallelWorkspacePlacement } from './pipeline-parallel-workspaces'
import { PipelineResourceComponent } from './pipeline-resource-component'
import type { FixtureReportTarget } from './pipeline-fixture-reports'

const scope: ParallelScope = {
  runId: 'run',
  stageId: 'fan-out',
  visitId: 'visit',
  projectId: 'fixture',
  workspaceId: 'fixture-workspace',
  workspaceInstanceId: 'fixture-instance',
  hostId: 'local'
}
const plan: ParallelStageExtension = {
  kind: 'foreach',
  itemsInput: 'reports',
  itemKey: 'key',
  body: { stageId: 'report', workspace: { kind: 'current' } },
  concurrency: 2,
  join: { acceptance: 'all-complete', onFailure: 'fail', empty: 'hold' }
}
const stageDigest = 'a'.repeat(64)

it('retains the exact branch receipts across restart, repinning and a conflicting write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-parallel-'))
  const file = join(root, 'pipeline.sqlite')
  let db = openPipelineStoreFile(file)
  const calls: string[] = []
  const writes: string[] = []
  const bothClaimed = Promise.withResolvers<void>()
  let lost:
    | { claim: ResourceClaim; request: { key: string; requestDigest: string; text: string } }
    | undefined
  const firstItems = [
    { key: 'a', reportId: 'r1', text: 'old-a' },
    { key: 'b', reportId: 'r2', text: 'old-b' },
    { key: 'c', reportId: 'r1', text: 'conflict' },
    { key: 'd', reportId: 'r4', text: 'unchanged' }
  ]
  const pins = (reports: typeof firstItems) =>
    pinParallelInputs(encode, plan, { reports }, ({ key }) => ({
      stageDigest,
      sourceCommit: null,
      dependencyDigests: { upstream: (key === 'a' ? 'b' : 'c').repeat(64) }
    }))
  const connect = () => {
    const journal = new PipelineParallelJournal(db, encode)
    const { reports } = new PipelineResourceComponent(db)
    const stage = new PipelineParallelStage({
      journal,
      authorize: async () => true,
      place: async () => ({
        ownership: 'borrowed',
        id: scope.workspaceId,
        instanceId: scope.workspaceInstanceId,
        projectId: scope.projectId,
        hostId: scope.hostId
      }),
      execute: async ({ selector, pin }): Promise<ParallelBranchResult> => {
        const { key, invocationId, attemptId, pinDigest } = selector
        const { reportId, text } = pin.input
        if (typeof reportId !== 'string' || typeof text !== 'string') {
          throw new Error('fixture_input_invalid')
        }
        calls.push(key)
        const target: FixtureReportTarget = {
          hostId: scope.hostId,
          namespace: 'fixture.report',
          slot: { workspaceInstanceId: scope.workspaceInstanceId, key: reportId },
          expected: { kind: 'absent' }
        }
        const claim = reports.acquire(
          {
            runId: scope.runId,
            visitId: scope.visitId,
            invocationId,
            attemptId,
            effectId: `effect:${attemptId}`
          },
          target
        )
        if (claim.code === 'resource_conflict') {
          return blockedParallelBranch('resource_conflict')
        }
        if (claim.code !== 'acquired') {
          throw new Error(claim.code)
        }
        if (text === 'old-b') {
          bothClaimed.resolve()
        }
        if (text === 'old-a' || text === 'old-b') {
          await bothClaimed.promise
        }
        const request = { key: attemptId, requestDigest: pinDigest, text }
        const applied = reports.write(claim.claim, request)
        if (applied.code !== 'applied') {
          throw new Error(applied.code)
        }
        writes.push(text)
        if (text === 'old-a') {
          lost = { claim: claim.claim, request }
          reports.release(claim.claim, { state: 'unknown' })
          throw new Error('fixture_reply_lost')
        }
        const released = reports.release(claim.claim, {
          state: 'applied',
          receiptId: applied.receiptId,
          observed: applied.observed
        })
        if (released.code !== 'released') {
          throw new Error(released.code)
        }
        return {
          state: 'complete',
          output: { reportId },
          evidence: [{ receiptId: applied.receiptId, digest: applied.contentDigest }],
          usage: { writes: 1 }
        }
      }
    })
    return { journal, reports, stage }
  }
  try {
    const first = connect()
    const admitted = first.journal.sync(scope, plan, pins(firstItems), 0)
    expect(first.journal.sync(scope, plan, pins(firstItems.toReversed()), 0)).toEqual(admitted)
    const launched = await first.stage.advance(scope, admitted.revision)
    expect(launched.branches.map(({ key, state, usage }) => [key, state, usage])).toEqual([
      ['a', 'unknown', null],
      ['b', 'complete', { writes: 1 }],
      ['c', 'missing', null],
      ['d', 'missing', null]
    ])
    expect(calls).toEqual(['a', 'b'])
    const original = launched.branches[0].attempt!
    const oldB = launched.branches[1].attempt!
    db.close()

    db = openPipelineStoreFile(file)
    const resumed = connect()
    expect(parallelView(resumed.journal.read(scope)!)).toEqual(launched)
    const conflict = await resumed.stage.advance(scope, launched.revision)
    expect(conflict.branches[2]).toMatchObject({
      key: 'c',
      state: 'blocked',
      reason: 'resource_conflict'
    })
    const sibling = await resumed.stage.advance(scope, conflict.revision)
    expect(sibling.branches[3]).toMatchObject({ key: 'd', state: 'complete', usage: { writes: 1 } })
    const rebound = resumed.journal.sync(
      scope,
      plan,
      pins([
        { ...firstItems[0], text: 'new-a' },
        { ...firstItems[1], reportId: 'r3', text: 'new-b' },
        ...firstItems.slice(2)
      ]),
      sibling.revision
    )
    expect(parallelView(rebound).branches.map(({ state }) => state)).toEqual([
      'unknown',
      'missing',
      'blocked',
      'complete'
    ])
    const preserved = resumed.journal.preserve(
      original,
      { kind: 'preserve', decisionId: 'owner-hold-a' },
      rebound.revision
    )
    const afterChange = await resumed.stage.advance(scope, preserved.revision)
    expect(afterChange.branches[0]).toMatchObject({
      state: 'unknown',
      attempt: original,
      disposition: { decisionId: 'owner-hold-a' }
    })
    expect(afterChange.branches[3]).toEqual(sibling.branches[3])
    expect(afterChange.join).toBe('held')
    expect(calls).toEqual(['a', 'b', 'c', 'd', 'b'])
    expect(writes.sort()).toEqual(['new-b', 'old-a', 'old-b', 'unchanged'])
    expect(resumed.journal.receipt(oldB)?.result).toMatchObject({
      state: 'complete',
      output: { reportId: 'r2' }
    })
    expect(resumed.journal.facts(scope.runId, 0, 100).at(-1)?.payload).toMatchObject({
      key: 'b',
      state: 'complete'
    })
    expect(resumed.journal.facts(scope.runId, 0, 100).map(({ payload }) => payload)).toContainEqual(
      expect.objectContaining({ key: 'a', state: 'unknown', disposition: 'preserve' })
    )
    expect(resumed.reports.verify(lost!.claim)).toEqual({ code: 'effect_unknown' })
    expect(resumed.reports.receipt(lost!.claim, lost!.request)).toMatchObject({ code: 'applied' })
    expect(() => parallelAcceptedOutputs(resumed.journal.read(scope)!)).toThrow(
      'pipeline_parallel_join_unaccepted'
    )
  } finally {
    db.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('places isolated work in a new managed Git checkout at the pinned commit', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-parallel-worktree-')))
  const db = openPipelineStoreFile(':memory:')
  const workspaceDir = join(root, 'workspaces')
  const path = join(root, 'repo')
  const git = async (cwd: string, ...args: string[]) =>
    (await gitExecFileAsync(args, { cwd })).stdout.trim()
  try {
    await git(root, 'init', '--quiet', 'repo')
    await git(path, 'config', 'core.hooksPath', join(root, 'no-hooks'))
    await git(
      path,
      '-c',
      'user.name=Orca Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '--quiet',
      '--allow-empty',
      '-m',
      'base'
    )
    const sourceCommit = await git(path, 'rev-parse', 'HEAD')
    const repo = storeRepo({ id: scope.projectId, path, kind: 'git' })
    const { projectId } = getProjectHostSetupForRepo([], repo)
    const workspaceId = getRepoMainWorktreeId(repo)
    const meta = new Map<string, WorktreeMeta>([
      [
        workspaceId,
        storeWorktreeMeta({ instanceId: scope.workspaceInstanceId, hostId: 'local', projectId })
      ]
    ])
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({
        getRepo: (id) => (id === repo.id ? repo : undefined),
        getRepos: () => [repo],
        getAllWorktreeMeta: () => Object.fromEntries(meta),
        getWorktreeMeta: (id) => meta.get(id),
        setWorktreeMeta: ({ id }, updates) => {
          const updated = { ...storeWorktreeMeta(), ...meta.get(id), ...updates }
          meta.set(id, updated)
          return updated
        },
        getSettings: () => ({ workspaceDir })
      })
    )
    const staticPlan: ParallelStageExtension = {
      kind: 'parallel',
      concurrency: 2,
      join: plan.join,
      branches: [
        { key: 'child', stageId: 'verify', inputKey: 'child', workspace: { kind: 'isolated' } },
        { key: 'parent', stageId: 'verify', inputKey: 'parent', workspace: { kind: 'current' } }
      ]
    }
    const pins = pinParallelInputs(
      encode,
      staticPlan,
      { child: { value: 'one' }, parent: { value: 'two' } },
      () => ({ stageDigest, sourceCommit, dependencyDigests: {} })
    )
    const parentScope = { ...scope, projectId, workspaceId }
    const journal = new PipelineParallelJournal(db, encode)
    const place = pipelineParallelWorkspacePlacement(runtime)
    const placementErrors: unknown[] = []
    const stage = new PipelineParallelStage({
      journal,
      authorize: async () => true,
      place: (attempt) =>
        place(attempt).catch((error: unknown) => {
          placementErrors.push(error)
          throw error
        }),
      execute: async ({ pin, selector }, binding) => {
        const observed = await runtime.showManagedWorktree(`id:${binding.id}`, 'local')
        if ((await git(observed.path, 'rev-parse', 'HEAD')) !== sourceCommit) {
          throw new Error('fixture_commit_changed')
        }
        return {
          state: 'complete',
          evidence: [{ receiptId: selector.attemptId, digest: pin.digest }],
          usage: null,
          output: pin.input
        }
      }
    })
    const admitted = journal.sync(parentScope, staticPlan, pins, 0)
    const completed = await stage.advance(parentScope, admitted.revision)
    expect(placementErrors).toEqual([])
    expect(completed.join).toBe('accepted')
    const isolated = completed.branches[0].workspace!
    expect(isolated).toMatchObject({
      ownership: 'owned',
      sourceCommit,
      creationId: completed.branches[0].attempt?.attemptId
    })
    expect(completed.branches[1].workspace).toMatchObject({
      ownership: 'borrowed',
      id: workspaceId
    })
    expect(parallelAcceptedOutputs(journal.read(parentScope)!)).toEqual([
      { key: 'child', output: { value: 'one' } },
      { key: 'parent', output: { value: 'two' } }
    ])
    const child = await runtime.showManagedWorktree(`id:${isolated.id}`, 'local')
    expect(child.path).not.toBe(path)
    expect(await git(child.path, 'rev-parse', 'HEAD')).toBe(sourceCommit)
    expect(await git(child.path, 'rev-parse', '--git-path', 'index')).not.toBe(
      await git(path, 'rev-parse', '--git-path', 'index')
    )
    expect(await git(path, 'rev-parse', 'HEAD')).toBe(sourceCommit)
  } finally {
    db.close()
    await rm(root, { recursive: true, force: true })
  }
})
