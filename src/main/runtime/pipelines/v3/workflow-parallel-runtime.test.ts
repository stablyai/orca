import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import { decodeWorkflowDraft } from '../../../../shared/pipelines/v3/workflow-compiler'
import { PARALLEL_WORKFLOW_PROFILE } from '../../../../shared/pipelines/v3/workflow-command-profile'
import { supportsWorkspaceCommandHost } from './workflow-command-process'
import { getProjectHostSetupForRepo } from '../../../../shared/project/host-setup/project-host-setup-lookup'
import { getRepoMainWorktreeId } from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { OrcaRuntimeService } from '../../orca-runtime'
import { PipelineController } from '../pipeline-controller'
import { pipelineSourceRevision } from '../pipeline-evidence'
import { PipelineStore } from '../pipeline-store'
import { openPipelineStoreFile } from '../pipeline-store-file'
import {
  partialRuntimeStore,
  storeRepo,
  storeWorktreeMeta
} from '../testing/pipeline-runtime-store.test-fixture'
import { PipelineParallelJournal } from './pipeline-parallel-journal'
import {
  startWorkflowParallel,
  workflowParallelScope,
  loadWorkflowParallel
} from './workflow-parallel-admission'
import { workflowParallelRuntime } from './workflow-parallel-runtime'

const empty = { type: 'object', properties: {}, required: [], additionalProperties: false }
const branchKey = { type: 'string', minLength: 1, maxLength: 128 }
const item = { ...empty, properties: { key: branchKey }, required: ['key'] }
const input = {
  ...empty,
  properties: { items: { type: 'array', items: item } },
  required: ['items']
}
const parallelInput = { ...empty, properties: { a: item, b: item }, required: ['a', 'b'] }
const childOutput = { ...empty, properties: { value: branchKey }, required: ['value'] }
const branches = {
  type: 'array',
  items: {
    ...empty,
    properties: { key: branchKey, output: childOutput },
    required: ['key', 'output']
  }
}
const output = { ...empty, properties: { branches }, required: ['branches'] }
const shared = { maxVisits: 1, recovery: { unknown: 'reconcile', interrupted: 'ownerRetry' } }
function parallelDraft(mode: 'parallel' | 'foreach', definition: unknown) {
  return decodeWorkflowDraft(
    encodePipelineJson({
      projectId: 'parallel-fixture',
      draftId: 'parallel-draft',
      draftRevision: 1,
      releaseId: 'review',
      compilerProfile: PARALLEL_WORKFLOW_PROFILE.id,
      operations: {},
      commands: { child: { kind: 'inline', definition } },
      plan: {
        $defs: {},
        inputSchema: mode === 'foreach' ? input : parallelInput,
        outputSchema: output,
        workspaceIsolation: 'reuseRunWorkspace',
        completionPolicy: 'workflow_complete',
        entryStageId: 'group',
        maxVisits: 1,
        outputs: {
          branches: {
            from: 'acceptedStage',
            stageId: 'group',
            visit: 'causalLatest',
            key: 'branches'
          }
        },
        stages: [
          {
            ...shared,
            id: 'group',
            ...(mode === 'foreach'
              ? {
                  kind: 'foreach',
                  itemsInput: 'items',
                  itemKey: 'key',
                  body: { stageId: 'child', workspace: { kind: 'isolated' } }
                }
              : {
                  kind: 'parallel',
                  branches: [
                    { key: 'a', stageId: 'child', workspace: { kind: 'current' }, inputKey: 'a' },
                    { key: 'b', stageId: 'child', workspace: { kind: 'isolated' }, inputKey: 'b' }
                  ]
                }),
            concurrency: 2,
            join: { acceptance: 'all-complete', onFailure: 'fail', empty: 'hold' },
            inputs: Object.fromEntries(
              (mode === 'foreach' ? ['items'] : ['a', 'b']).map((key) => [
                key,
                { from: 'runInput', key }
              ])
            ),
            inputSchema: mode === 'foreach' ? input : parallelInput,
            outputSchema: output,
            acceptance: { ownerGate: true },
            edges: [{ id: 'done', on: 'accepted', to: { end: 'completed' } }]
          },
          {
            ...shared,
            id: 'child',
            kind: 'operation',
            target: { namespace: 'workspace', selector: 'runWorkspace' },
            inputs: {},
            inputSchema: item,
            outputSchema: childOutput,
            acceptance: { ownerGate: false },
            edges: []
          }
        ]
      }
    })
  )
}

it.skipIf(!supportsWorkspaceCommandHost()).each(['parallel', 'foreach'] as const)(
  'recovers the %s join from Command receipts without repeating either process',
  async (mode) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-native-foreach-')))
    const file = join(root, 'pipeline.sqlite')
    const resources: { close(): void }[] = []
    const close = () => {
      for (const resource of resources.splice(0)) {
        resource.close()
      }
    }
    const path = join(root, 'repo')
    const marker = join(root, 'executions')
    const git = async (cwd: string, ...argv: string[]) => gitExecFileAsync(argv, { cwd })
    try {
      await git(root, 'init', '--quiet', 'repo')
      await git(path, 'config', 'core.hooksPath', join(root, 'disabled-hooks'))
      const script = 'verify.cjs'
      const body = `const fs = require('node:fs')
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
fs.appendFileSync(process.argv[2], process.cwd() + '\\n')
process.stdout.write(JSON.stringify({ value: input.key }))
`
      const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
      await writeFile(join(path, script), body)
      await git(path, 'add', script)
      const program = await realpath(process.execPath)
      const draft = parallelDraft(mode, {
        program: { path: program, sha256: hash(await readFile(program)) },
        script: { path: script, sha256: hash(body) },
        argv: [marker],
        cwd: '.',
        timeoutMs: 10000,
        input: 'stdin-json',
        result: { kind: 'json', maxBytes: 4096 }
      })
      await git(
        path,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '--quiet',
        '--allow-empty',
        '-m',
        'base'
      )
      const repo = storeRepo({ id: draft.projectId, path, kind: 'git' })
      const workspaceId = getRepoMainWorktreeId(repo)
      const { projectId } = getProjectHostSetupForRepo([], repo)
      const meta = new Map<string, WorktreeMeta>([
        [workspaceId, storeWorktreeMeta({ instanceId: 'parent', projectId, hostId: 'local' })]
      ])
      const runtime = new OrcaRuntimeService(
        partialRuntimeStore({
          getRepo: (id) => (id === repo.id ? repo : undefined),
          getRepos: () => [repo],
          getAllWorktreeMeta: () => Object.fromEntries(meta),
          getWorktreeMeta: (id) => meta.get(id),
          setWorktreeMeta: ({ id }, updates) => {
            const next = { ...storeWorktreeMeta(), ...meta.get(id), ...updates }
            meta.set(id, next)
            return next
          },
          getSettings: () => ({ workspaceDir: join(root, 'workspaces') })
        })
      )
      const connect = (loseReply: boolean) => {
        const store = new PipelineStore(file)
        const db = openPipelineStoreFile(file)
        resources.push(db, store)
        const journal = new PipelineParallelJournal(db, encodePipelineJson, (id) => store.getV2(id))
        const update = store.operationsV3.update.bind(store.operationsV3)
        store.operationsV3.update = (previous, patch) => {
          const receipt = update(previous, patch)
          if (loseReply && patch.disposition === 'accepted') {
            loseReply = false
            throw new Error('pipeline_store_outcome_unknown')
          }
          return receipt
        }
        const assertWorkspace = async (workspace: { id: string; instanceId: string }) => {
          const current = await runtime.showManagedWorktree(`id:${workspace.id}`, 'local')
          if (current.instanceId !== workspace.instanceId) {
            throw new Error('pipeline_workspace_instance_changed')
          }
        }
        const env = {
          templates: store.templatesV2.workflows,
          sourceRevision: pipelineSourceRevision,
          store,
          runtime,
          journal,
          assertWorkspace,
          wake: () => {}
        }
        const worker = workflowParallelRuntime(env)
        const unsupported = async (): Promise<never> => {
          throw new Error('unexpected generic executor')
        }
        const controller = new PipelineController(store, {
          start: unsupported,
          settled: unsupported,
          sourceRevision: pipelineSourceRevision,
          checks: unsupported,
          reviewCommit: unsupported
        })
        const locked = (runId: string, fn: typeof worker.advance) =>
          controller.withInvocationLock(runId, () => fn(store.getV2(runId)))
        return { env, store, journal, worker, locked }
      }
      const first = connect(true)
      const { store } = first
      const saved = await first.env.templates.saveDraft({
        projectId: repo.id,
        requestId: 'save',
        expectedRevision: 0,
        jsonText: encodePipelineJson(draft)
      })
      const preview = await first.env.templates.preview({
        projectId: repo.id,
        draftId: saved.draft.draftId,
        expectedRevision: saved.draft.draftRevision
      })
      await first.env.templates.publish({
        projectId: repo.id,
        requestId: 'publish',
        previewId: preview.previewId
      })
      const pin = { key: preview.receipt.key, digest: preview.receipt.compiledDigest }
      const worktree = await runtime.showManagedWorktree(`id:${workspaceId}`, 'local')
      const request = {
        pin,
        requestId: 'start',
        jsonText:
          mode === 'foreach'
            ? '{"items":[{"key":"b"},{"key":"a"}]}'
            : '{"a":{"key":"a"},"b":{"key":"b"}}'
      }
      const { runId } = await startWorkflowParallel(first.env, request, worktree)
      expect(await first.locked(runId, first.worker.advance)).toBe(true)
      const held = await first.worker.status(repo.id, runId)
      expect(held?.parallel?.join).toBe('held')
      expect(held?.parallel?.branches.map(({ state }) => state).toSorted()).toEqual([
        'complete',
        'unknown'
      ])
      const original = held?.parallel?.branches.map(({ key, attempt }) => [key, attempt?.attemptId])
      const run = store.getV2(runId)
      const loaded = (await loadWorkflowParallel(first.env.templates, run))!
      const visit = workflowParallelScope(loaded.binding, run)
      const state = first.journal.read(visit)!
      expect(() =>
        first.journal.reserve(visit, state.revision, {
          ...state.owner!,
          expectedRunRevision: run.revision - 1
        })
      ).toThrow('pipeline_parallel_owner_changed')
      close()

      const resumed = connect(false)
      await resumed.locked(runId, resumed.worker.restore)
      expect((await resumed.worker.status(repo.id, runId))?.parallel?.join).toBe('accepted')
      await resumed.locked(runId, resumed.worker.advance)
      const pending = resumed.store.getV2(runId)
      expect(pending.state).toBe('waiting_owner')
      expect(pending.pendingDecision?.proposedOutcomeId).toBe('passed')
      resumed.store.commandV2(runId, {
        requestId: 'accept',
        expectedRevision: pending.revision,
        expectedInstanceId: pending.workspace.instanceId,
        command: { ...pending.pendingDecision!, kind: 'decide', action: 'accept' }
      })
      const complete = await resumed.worker.status(repo.id, runId)
      expect(complete).toMatchObject({
        state: 'completed',
        outputs: {
          branches: [
            { key: 'a', output: { value: 'a' } },
            { key: 'b', output: { value: 'b' } }
          ]
        }
      })
      expect(
        complete?.parallel?.branches.map(({ key, attempt }) => [key, attempt?.attemptId])
      ).toEqual(original)
      expect(await startWorkflowParallel(resumed.env, request, worktree)).toMatchObject({
        runId,
        state: 'completed'
      })
      const executions = (await readFile(marker, 'utf8')).trim().split('\n')
      expect(complete?.operations).toHaveLength(2)
      for (const operation of complete?.operations ?? []) {
        const receipt = await resumed.worker.receipt({
          ...operation,
          runId,
          hostId: 'local',
          projectId: repo.id
        })
        expect(receipt).toMatchObject({
          identity: {
            invocation: {
              visitId: visit.visitId,
              workspaceInstanceId: operation.workspaceInstanceId
            }
          },
          execution: { exitCode: 0 },
          acceptance: { output: { value: operation.branchKey } }
        })
      }
      expect(new Set(executions).size).toBe(2)
      expect(executions).toHaveLength(2)
      expect(executions.includes(path)).toBe(mode === 'parallel')
    } finally {
      close()
      await rm(root, { recursive: true, force: true })
    }
  }
)
