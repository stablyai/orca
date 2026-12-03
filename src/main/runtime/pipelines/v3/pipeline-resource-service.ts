import {
  ResourceAttempt,
  ResourceClaim,
  ResourceEffectOutcome,
  type ResourceClaimPort,
  type ResourceRefusal,
  type ResourceUnsupported
} from '../../../../shared/pipelines/v3/pipeline-v3-resource-contracts'
import {
  PipelineResourceId,
  PipelineTargetSelector,
  TargetPin,
  sameTargetExpectation,
  targetSlotKey
} from '../../../../shared/pipelines/v3/pipeline-v3-target'
import type { PipelineResourceStorePort } from './pipeline-resource-store-port'
import {
  observeLocalPipelineTarget,
  type PipelineResourceWorkspace
} from './pipeline-local-targets'

type ResourceAccess = 'observe' | 'write'

type ResourcePreview =
  | {
      code: 'resolved'
      target: TargetPin
      ownership: 'unoccupied' | 'borrowed'
      access: ResourceAccess
    }
  | ResourceUnsupported
  | { code: 'target_changed' }

type WorkspaceLookup = (id: string) => Promise<PipelineResourceWorkspace | undefined>

function unsupported(
  required: TargetPin['namespace'],
  at: ResourceUnsupported['at']
): ResourceUnsupported {
  return { code: 'pipeline_contract_unsupported', kind: 'target', required, at }
}

export class PipelineResourceService {
  constructor(
    private readonly store: PipelineResourceStorePort,
    private readonly lookupWorkspace: WorkspaceLookup
  ) {}

  async preview(
    workspace: PipelineResourceWorkspace,
    selector: PipelineTargetSelector,
    access: ResourceAccess,
    key?: string
  ): Promise<ResourcePreview> {
    const { namespace } = PipelineTargetSelector.parse(selector)
    if (workspace.hostId !== 'local') {
      return unsupported(namespace, 'preview')
    }
    if (namespace === 'fixture.report') {
      if (!(await this.currentWorkspace(workspace))) {
        return { code: 'target_changed' }
      }
      const target: Extract<TargetPin, { namespace: 'fixture.report' }> = {
        hostId: workspace.hostId,
        namespace,
        slot: { workspaceInstanceId: workspace.instanceId, key: PipelineResourceId.parse(key) },
        expected: { kind: 'absent' }
      }
      target.expected = await this.store.reports.observe(target)
      return {
        code: 'resolved',
        target: TargetPin.parse(target),
        ownership: target.expected.kind === 'absent' ? 'unoccupied' : 'borrowed',
        access
      }
    }
    if ((namespace !== 'git.index' && namespace !== 'workspace') || access === 'write') {
      return unsupported(namespace, 'preview')
    }
    if (!(await this.currentWorkspace(workspace))) {
      return { code: 'target_changed' }
    }
    if (namespace === 'git.index' && workspace.kind !== 'git') {
      return unsupported(namespace, 'preview')
    }
    const target = await observeLocalPipelineTarget(workspace, namespace)
    return target
      ? { code: 'resolved', target: TargetPin.parse(target), ownership: 'borrowed', access }
      : { code: 'target_changed' }
  }

  forRun(
    runId: string,
    workspace: PipelineResourceWorkspace,
    access: ResourceAccess
  ): ResourceClaimPort {
    const matches = (owner: ResourceAttempt, target: TargetPin) =>
      owner.runId === runId &&
      target.hostId === workspace.hostId &&
      (target.namespace !== 'fixture.report' ||
        target.slot.workspaceInstanceId === workspace.instanceId)
    return {
      acquire: async (owner, target) => {
        owner = ResourceAttempt.parse(owner)
        target = TargetPin.parse(target)
        if (!matches(owner, target)) {
          return { code: 'resource_claim_stale' }
        }
        const refused = await this.validateTarget(workspace, target, access, 'acquire')
        if (refused) {
          return refused
        }
        return target.namespace === 'fixture.report'
          ? this.store.reports.acquire(owner, target)
          : this.store.journal.acquire(owner, target)
      },
      verify: async (claim) => {
        claim = ResourceClaim.parse(claim)
        if (!matches(claim.owner, claim.target)) {
          return { code: 'resource_claim_stale' }
        }
        const verified = await this.store.journal.verify(claim)
        if (verified.code !== 'verified') {
          return verified
        }
        const refused = await this.validateTarget(workspace, claim.target, access, 'verify')
        if (refused) {
          return refused
        }
        return claim.target.namespace === 'fixture.report'
          ? this.store.reports.verify(claim)
          : this.store.journal.verify(claim)
      },
      release: async (claim, outcome) => {
        claim = ResourceClaim.parse(claim)
        outcome = ResourceEffectOutcome.parse(outcome)
        if (!matches(claim.owner, claim.target)) {
          return { code: 'resource_claim_stale' }
        }
        if (claim.target.namespace === 'fixture.report') {
          return access === 'write'
            ? this.store.reports.release(claim, outcome)
            : { code: 'resource_claim_stale' }
        }
        return this.store.journal.release(
          claim,
          outcome.state === 'applied' ? { state: 'unknown' } : outcome
        )
      }
    }
  }

  private async validateTarget(
    workspace: PipelineResourceWorkspace,
    target: TargetPin,
    access: ResourceAccess,
    at: 'acquire' | 'verify'
  ): Promise<ResourceUnsupported | ResourceRefusal | undefined> {
    const { namespace } = target
    if (namespace === 'fixture.report' && workspace.hostId === 'local') {
      if (access !== 'write') {
        return unsupported(namespace, at)
      }
      return (await this.currentWorkspace(workspace)) ? undefined : { code: 'target_changed' }
    }
    if (access === 'write' || (namespace !== 'git.index' && namespace !== 'workspace')) {
      return unsupported(namespace, at)
    }
    const preview = await this.preview(workspace, { namespace, selector: 'runWorkspace' }, access)
    if (preview.code !== 'resolved') {
      return preview.code === 'target_changed' ? preview : unsupported(namespace, at)
    }
    return targetSlotKey(preview.target) === targetSlotKey(target) &&
      sameTargetExpectation(preview.target.expected, target.expected)
      ? undefined
      : { code: 'target_changed' }
  }

  private async currentWorkspace(pinned: PipelineResourceWorkspace): Promise<boolean> {
    const found = await this.lookupWorkspace(pinned.id)
    return Boolean(
      found &&
      found.id === pinned.id &&
      found.instanceId === pinned.instanceId &&
      found.projectId === pinned.projectId &&
      found.path === pinned.path &&
      found.hostId === pinned.hostId &&
      found.kind === pinned.kind
    )
  }
}
