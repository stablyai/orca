import type { OrcaRuntimeService } from '../../orca-runtime'
import type { PipelineRuntime } from '../pipeline-runtime'
import { PipelineResourceService } from './pipeline-resource-service'
import { pipelineResourceWorkspaceLookup } from './pipeline-resource-workspaces'
import type { WorkflowOperationEnvironment } from './workflow-operation-runtime'

export function createWorkflowOperationEnvironment(
  runtime: OrcaRuntimeService,
  service: PipelineRuntime
): WorkflowOperationEnvironment {
  return {
    templates: service.store.templatesV3,
    store: service.store,
    resources: new PipelineResourceService(
      service.store.resourcesV3,
      pipelineResourceWorkspaceLookup(runtime)
    ),
    reports: service.store.resourcesV3.reports,
    operations: service.store.operationsV3,
    parallel: service.store.parallelV3,
    readHostConfig: () => process.env.ORCA_PIPELINE_FIXTURE_CONFIG,
    sourceRevision: service.v2Ports.sourceRevision,
    assertWorkspace: (workspace) => service.assertWorkspace(workspace),
    lookupClaim: async (owner, target) => service.store.workflowOperationClaim(owner, target),
    settle: async (input) => service.store.settleWorkflowOperation(input),
    writeReport: async (input) => service.store.writeWorkflowOperationReport(input),
    wake: () => service.wake()
  }
}
