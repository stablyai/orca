import type Database from '../../../sqlite/sync-database'
import { compilePipelineV2 } from '../../../../shared/pipelines/v2/pipeline-v2-compiler'
import type { PipelineV2Admission } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import { isWorkflowCompositionRun } from '../../../../shared/pipelines/v3/workflow-command-profile'
import { readWorkflowReleaseAt } from './workflow-release-store'
import { readWorkflowEngineRun } from './workflow-templates'
import { readWorkflowEngineBinding } from './workflow-native-run-binding'
import { lowerWorkflowComposition } from './workflow-composition-plan'

export function pipelineNativeAdmissionDigest(
  db: Database.Database,
  admission: PipelineV2Admission
) {
  if (!isWorkflowCompositionRun(admission.id)) {
    const { digest: _digest, engineVersion: _engine, ...template } = admission.definition
    return compilePipelineV2(template).digest
  }
  const binding = readWorkflowEngineBinding(readWorkflowEngineRun(db, admission.id)?.data)
  const { key, digest } = binding
  const envelope = readWorkflowReleaseAt(db, key.projectId, key.id, key.version)
  if (
    !envelope ||
    envelope.digest !== digest ||
    encodePipelineJson(binding.admission) !== encodePipelineJson(admission) ||
    binding.model?.mixedRegistryDigest !== digest
  ) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  return lowerWorkflowComposition(envelope, 'admission').definition.digest
}
