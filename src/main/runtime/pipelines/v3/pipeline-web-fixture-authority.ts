import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { OperationPin } from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { pipelineCommit } from '../pipeline-evidence'
import type { PipelineStorePort } from '../pipeline-store-port'
import {
  observeLocalPipelineTarget,
  type PipelineResourceWorkspace
} from './pipeline-local-targets'
import type { OperationIdentity } from './pipeline-operation-contract'
import { PipelineOperationRegistry } from './pipeline-operation-registry'
import { PipelineOperationStage } from './pipeline-operation-stage'
import { PipelineResourceService } from './pipeline-resource-service'
import {
  webFixtureFilesAvailable,
  webFixtureGranted,
  webFixtureHostConfig
} from './pipeline-web-fixture-host'
import { registerPipelineWebFixtureOperation } from './pipeline-web-fixture-operation'
import {
  assertWebFixtureReceipt,
  readWebFixtureBinding,
  webFixtureOperationSubject
} from './pipeline-web-fixture-run'
import { workflowOperationCodec } from './workflow-operation-host'
import type { WebFixtureStorePort } from './pipeline-web-fixture-store'

export type PipelineWebFixtureScope = {
  workspace: PipelineResourceWorkspace
  hostId: string
  runtimeId: string
}

export type WebFixtureEnvironment = {
  store: Pick<
    PipelineStorePort,
    | 'createV2'
    | 'getV2'
    | 'hasV2'
    | 'commandV2'
    | 'resourcesV3'
    | 'operationsV3'
    | 'workflowOperationClaim'
  > & {
    webFixtureV3: WebFixtureStorePort
  }
  lookupWorkspace: (id: string) => Promise<PipelineResourceWorkspace | undefined>
  sourceRevision: (workspace: PipelineV2Run['workspace']) => Promise<string>
  readHostConfig: () => string | undefined
}

export class PipelineWebFixtureAuthority {
  private readonly resources: PipelineResourceService

  constructor(private readonly env: WebFixtureEnvironment) {
    this.resources = new PipelineResourceService(env.store.resourcesV3, env.lookupWorkspace)
  }

  async incarnation(scope: PipelineWebFixtureScope) {
    const latest = await this.env.lookupWorkspace(scope.workspace.id)
    if (!latest || encodePipelineJson(latest) !== encodePipelineJson(scope.workspace)) {
      return undefined
    }
    const target = await observeLocalPipelineTarget(latest, 'workspace')
    return target?.expected.kind === 'existing' ? target.expected.incarnation : undefined
  }

  private host(scope: PipelineWebFixtureScope, run?: PipelineV2Run) {
    if (scope.workspace.kind !== 'git' || scope.workspace.hostId !== 'local') {
      return undefined
    }
    const config = webFixtureHostConfig(this.env.readHostConfig(), scope.hostId)
    if (!config) {
      return undefined
    }
    const { store } = this.env
    const reports = store.resourcesV3.reports
    const operation = registerPipelineWebFixtureOperation(
      config.installation,
      workflowOperationCodec,
      {
        receipt: (...args) => reports.receipt(...args),
        write: async (claim, input) => {
          if (!run) {
            throw new Error('pipeline_fixture_owner_changed')
          }
          return store.webFixtureV3.writeReport({
            runId: run.id,
            expectedRevision: run.revision,
            claim,
            input
          })
        }
      },
      store.operationsV3
    )
    if (!webFixtureGranted(config, scope.workspace.projectId, operation.manifest)) {
      return undefined
    }
    const { id, revision } = operation.manifest.body
    const pin = { id, revision, digest: operation.manifest.digest }
    return { pin, operation, installation: config.installation }
  }

  async available(scope: PipelineWebFixtureScope, authorize: () => void) {
    authorize()
    const host = this.host(scope)
    if (
      !host ||
      !(await this.incarnation(scope)) ||
      !(await pipelineCommit(scope.workspace.path).catch(() => undefined)) ||
      !(await webFixtureFilesAvailable(host.installation))
    ) {
      return undefined
    }
    authorize()
    return host.pin
  }

  async assertScopedRun(scope: PipelineWebFixtureScope, run: PipelineV2Run, authorize: () => void) {
    authorize()
    const binding = readWebFixtureBinding(run)
    const { kind: _kind, ...workspace } = scope.workspace
    if (
      binding.request.expectedHostId !== scope.hostId ||
      encodePipelineJson(run.workspace) !== encodePipelineJson(workspace) ||
      binding.incarnation !== (await this.incarnation(scope))
    ) {
      throw new Error('pipeline_fixture_scope_changed')
    }
    if (
      encodePipelineJson(this.host(scope)?.pin ?? null) !==
      encodePipelineJson(binding.request.operation)
    ) {
      throw new Error('pipeline_fixture_grant_or_pin_unavailable')
    }
    authorize()
    return binding
  }

  stage(
    scope: PipelineWebFixtureScope,
    run: PipelineV2Run,
    pin: OperationPin,
    authorize: () => void
  ) {
    const host = this.host(scope, run)
    const subject = webFixtureOperationSubject(run)
    if (!host || !subject || encodePipelineJson(host.pin) !== encodePipelineJson(pin)) {
      throw new Error('pipeline_fixture_grant_or_pin_unavailable')
    }
    const { store } = this.env
    const journal = store.operationsV3
    const current = async (
      identity: OperationIdentity,
      phase: 'execute' | 'reconcile' | 'accept'
    ) => {
      await this.assertScopedRun(scope, run, authorize)
      assertWebFixtureReceipt(run, identity)
      const latest = await store.getV2(run.id)
      if (
        latest.revision !== run.revision ||
        !latest.definitionEnabled ||
        latest.activeInvocationId !== subject.invocation.id ||
        (phase === 'execute' && latest.state !== 'running') ||
        (phase !== 'reconcile' &&
          (latest.state === 'paused' ||
            (await this.env.sourceRevision(latest.workspace)) !== run.sourceRevision))
      ) {
        return 'invocation_stale' as const
      }
      authorize()
      return 'allowed' as const
    }
    return new PipelineOperationStage({
      codec: workflowOperationCodec,
      registry: new PipelineOperationRegistry(workflowOperationCodec, [host.operation]),
      journal: {
        ...journal,
        reserve: (identity) => journal.reserve(identity),
        read: (id) => journal.read(id),
        facts: (id, after, limit) => journal.facts(id, after, limit),
        update: (previous, patch) =>
          patch.acceptance
            ? store.webFixtureV3.acceptReceipt(run.revision, previous, patch.acceptance)
            : journal.update(previous, patch)
      },
      claims: {
        ...this.resources.forRun(run.id, scope.workspace, 'write'),
        lookup: async (owner, target) => store.workflowOperationClaim(owner, target)
      },
      authority: {
        authorize: (identity, _manifest, phase) => current(identity, phase),
        accept: (identity) => current(identity, 'accept')
      }
    })
  }
}
