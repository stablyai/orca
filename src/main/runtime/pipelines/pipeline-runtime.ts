import { access } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  PipelineCheck,
  type PipelineRun,
  type PipelineSelection
} from '../../../shared/pipelines/pipeline-contracts'
import type { Worktree } from '../../../shared/worktree/types'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { PipelineStorePort } from './pipeline-store-port'
import { PipelineStoreWorkerClient } from './pipeline-store-worker-client'
import { bindAdmittedPipeline } from './pipeline-admitted-run'
import { createWorkflowOperationEnvironment } from './v3/workflow-operation-environment'
import { workflowParallelRuntime } from './v3/workflow-parallel-runtime'
import { restoreLegacyPipelineCheck } from './pipeline-legacy-check-recovery'
import { nativeWebFixtureRuntime } from './v3/pipeline-web-fixture-native-runtime'
import {
  workflowOperationDispatch,
  type WorkflowOperationEnvironment
} from './v3/workflow-operation-runtime'
import { PipelineController } from './pipeline-controller'
import { pipelineWorkerPorts } from './pipeline-worker-adapter'
import {
  pipelineSourceRevision,
  runPipelineChecks,
  pipelineReviewCommit,
  validatePipelineFileEvidence
} from './pipeline-evidence'
import { availablePipelines, resolvePipeline, pipelineProfileHostReady } from './pipeline-profiles'
import { onPipelineProfilesChanged } from './pipeline-profile-events'
import {
  observePipelineV2RuntimeInput,
  pipelineV2RuntimePorts,
  pumpPipelineV2
} from './v2/pipeline-v2-runtime'
import type { PipelineV2Ports } from './v2/pipeline-v2-execution'
import { restorePipelineV2 } from './v2/pipeline-v2-recovery'
import { admitPipelineV2 } from './v2/pipeline-v2-admission'
import { pipelineV2LaunchEnvironment } from './v2/pipeline-v2-native-launch'
import type { Repo } from '../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { failPipelineSetup, releasePipelineSetup } from './pipeline-setup'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'

const filePath = () => join(getAppEnvironment().getPath('userData'), 'pipelines', 'runs.sqlite')

export class PipelineRuntime {
  readonly store: PipelineStorePort
  readonly controller: PipelineController
  readonly v2Ports: PipelineV2Ports
  readonly workflowOperationsV3: WorkflowOperationEnvironment
  readonly workflowParallelV3: ReturnType<typeof workflowParallelRuntime>
  readonly webFixtureV3: ReturnType<typeof nativeWebFixtureRuntime>
  private readonly stopInput: () => void
  private scheduled = false
  private disposed = false
  private readonly stop: () => void
  private readonly stopProfiles: () => void
  private readonly setupObservers = new Map<string, AbortController>()

  constructor(
    private readonly runtime: OrcaRuntimeService,
    publish?: (event: RuntimeClientEvent) => void
  ) {
    this.store = new PipelineStoreWorkerClient(filePath(), publish ?? (() => {})).store
    this.v2Ports = pipelineV2RuntimePorts(
      runtime,
      (workspace) => this.assertWorkspace(workspace),
      this.store
    )
    this.workflowOperationsV3 = createWorkflowOperationEnvironment(runtime, this)
    this.workflowParallelV3 = workflowParallelRuntime({
      store: this.store,
      runtime,
      journal: this.store.parallelV3,
      templates: this.store.templatesV3,
      assertWorkspace: (workspace) => this.assertWorkspace(workspace),
      sourceRevision: this.v2Ports.sourceRevision
    })
    this.v2Ports.workflowOperation = workflowOperationDispatch(this.workflowOperationsV3)
    this.v2Ports.workflowParallel = this.workflowParallelV3.advance
    this.controller = new PipelineController(
      this.store,
      {
        ...pipelineWorkerPorts(runtime),
        sourceRevision: async (workspace) => {
          await this.assertWorkspace(workspace)
          return pipelineSourceRevision(workspace)
        },
        checks: (run) => runPipelineChecks(run, run.checkSnapshot),
        reviewCommit: pipelineReviewCommit,
        validateEvidence: validatePipelineFileEvidence
      },
      this.v2Ports
    )
    this.webFixtureV3 = nativeWebFixtureRuntime(runtime, this)
    this.stopInput = observePipelineV2RuntimeInput(runtime, this)
    this.stop = runtime.crewChanges.subscribe(() => this.wake())
    this.stopProfiles = onPipelineProfilesChanged(() => this.wake())
    getAppEnvironment().onWillQuit(async () => await this.dispose())
  }

  async assertWorkspace(workspace: PipelineRun['workspace']): Promise<void> {
    const found = await this.runtime.showManagedWorktree(`id:${workspace.id}`, 'local')
    if (
      !found ||
      found.instanceId !== workspace.instanceId ||
      found.path !== workspace.path ||
      found.repoId !== workspace.projectId ||
      (found.hostId && found.hostId !== 'local')
    ) {
      throw new Error('pipeline_workspace_instance_changed')
    }
  }

  async validateSelection(selection: PipelineSelection, repoId: string) {
    const definition = await resolvePipeline(selection)
    const checks = z
      .array(PipelineCheck)
      .max(16)
      .parse(await this.store.configuredChecks(repoId))
    if (definition.profile.checks.some((id) => !checks.some((check) => check.id === id))) {
      throw new Error('pipeline_project_checks_unconfigured')
    }
    return { definition, checks }
  }

  bind(worktree: Worktree, selection: PipelineSelection, task: string, requestId: string) {
    return bindAdmittedPipeline(this.store, worktree, selection, task, requestId)
  }

  admitV2(selection: unknown, task: string, creationId: string, payload: unknown, repo: Repo) {
    return admitPipelineV2(
      {
        store: this.store,
        launch: this.launchEnvironment(),
        project: {
          id: repo.id,
          path: repo.path,
          kind: isFolderRepo(repo) ? 'folder' : 'git',
          hostId: getRepoExecutionHostId(repo)
        }
      },
      selection,
      task,
      creationId,
      payload
    )
  }

  launchEnvironment() {
    return pipelineV2LaunchEnvironment(this.runtime)
  }

  wake(): void {
    if (this.disposed || this.scheduled) {
      return
    }
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      if (this.disposed) {
        return
      }
      void this.pump().catch((error: unknown) => console.error('[pipelines]', error))
    })
  }

  private async pump(): Promise<void> {
    await pumpPipelineV2(this)
    if (!pipelineProfileHostReady()) {
      return
    }
    const available = await availablePipelines()
    for (let run of await this.store.pending()) {
      if (!['running', 'reconciliation_required'].includes(run.state)) {
        continue
      }
      try {
        await this.assertWorkspace(run.workspace)
        if (
          !available.some(
            (row) =>
              row.digest === run.definitionDigest &&
              row.provider.pluginKey === run.provider?.pluginKey &&
              row.provider.fingerprint === run.provider?.fingerprint
          )
        ) {
          if (run.state === 'running') {
            await this.store.command(run.id, {
              requestId: `provider-paused:${run.id}:${run.revision}`,
              expectedRevision: run.revision,
              command: {
                kind: 'pause',
                reason:
                  'Profile disabled or changed; restore the exact approved profile before resuming'
              }
            })
          }
          continue
        }
        // Checks have no recoverable live worker after a host restart. An explicit resume reruns them.
        if (run.active?.sessionId === 'runtime-checks') {
          continue
        }
        do {
          const before = run.revision
          await this.controller.advance(run.id)
          run = await this.store.get(run.id)
          if (run.revision === before || run.active || run.state !== 'running') {
            break
          }
        } while (!this.disposed)
      } catch (error) {
        run = await this.store.get(run.id)
        await this.store.command(run.id, {
          requestId: `runtime-stopped:${run.id}:${run.revision}`,
          expectedRevision: run.revision,
          command: { kind: 'uncertain', reason: String(error).slice(0, 500) }
        })
      }
    }
  }

  async restore(): Promise<void> {
    await restorePipelineV2(
      this.store,
      this.v2Ports,
      this.controller,
      this.workflowParallelV3.restore
    )
    for (const run of await this.store.pendingV2()) {
      if (run.setupHold?.terminalHandle) {
        this.observeSetup(run.id, run.setupHold.terminalHandle)
      }
    }
    for (const run of await this.store.pending()) {
      if (run.setupHold?.terminalHandle) {
        this.observeSetup(run.id, run.setupHold.terminalHandle)
      }
      await restoreLegacyPipelineCheck(this.store, run)
    }
    this.wake()
  }

  observeSetup(id: string, terminal: string): void {
    if (this.setupObservers.has(id)) {
      return
    }
    const abort = new AbortController()
    this.setupObservers.set(id, abort)
    const timeout = setTimeout(() => abort.abort(new Error('pipeline_setup_timeout')), 600000)
    void this.runtime
      .waitForSetupTerminalCompletion(terminal, abort.signal)
      .then(async (completion) => {
        if (completion.exitCode !== 0) {
          throw new Error(`pipeline_setup_failed:${completion.exitCode}`)
        }
        await this.releaseSetup(id)
      })
      .catch(async (error: unknown) => {
        if (this.disposed) {
          return
        }
        await failPipelineSetup(this.store, id, String(error).slice(0, 500))
      })
      .finally(() => {
        clearTimeout(timeout)
        this.setupObservers.delete(id)
      })
  }

  async releaseSetup(id: string): Promise<void> {
    if (this.disposed) {
      return
    }
    await releasePipelineSetup(this.store, id)
    this.wake()
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return
    }
    this.disposed = true
    for (const observer of this.setupObservers.values()) {
      observer.abort()
    }
    this.stop()
    this.stopProfiles()
    this.stopInput()
    this.webFixtureV3.dispose()
    await this.store.close()
  }
}

export async function restorePipelineRuntime(runtime: OrcaRuntimeService): Promise<void> {
  // Ordinary startup does not open/create a pipeline database.
  if (!hasAppEnvironment()) {
    return
  }
  try {
    await access(filePath())
  } catch {
    return
  }
  try {
    await runtime.pipelineRuntime.restore()
  } catch (error) {
    console.error('[pipelines] Saved runs could not be restored:', error)
  }
}
