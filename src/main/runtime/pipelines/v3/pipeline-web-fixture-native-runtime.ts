import type { OrcaRuntimeService } from '../../orca-runtime'
import type { PipelineRuntime } from '../pipeline-runtime'
import { pipelineResourceWorkspaceLookup } from './pipeline-resource-workspaces'
import { PipelineWebFixtureRuntime } from './pipeline-web-fixture-runtime'

export function nativeWebFixtureRuntime(
  runtime: OrcaRuntimeService,
  service: Pick<PipelineRuntime, 'store' | 'controller' | 'v2Ports'>
) {
  return new PipelineWebFixtureRuntime({
    store: service.store,
    controller: service.controller,
    lookupWorkspace: pipelineResourceWorkspaceLookup(runtime, { activeOnly: true }),
    sourceRevision: service.v2Ports.sourceRevision,
    readHostConfig: () => process.env.ORCA_PIPELINE_WEB_FIXTURE_CONFIG
  })
}
