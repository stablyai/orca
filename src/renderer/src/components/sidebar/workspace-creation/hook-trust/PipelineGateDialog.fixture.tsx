import { defineFixture } from '@/component-fixtures/component-fixture'
import type { PipelineGateRequest } from '#shared/pipelines/pipeline-gate-request'
import { PipelineGateDialog } from './PipelineGateDialog'

const request: PipelineGateRequest = {
  type: 'pipelineGateRequested',
  runId: 'run_fixture',
  pipelineId: 'review',
  pipelineName: 'Implement and verify',
  stageId: 'release-gate',
  attempt: 1,
  checks: [
    { expression: 'stages.verify.exitCode == 0', passed: true },
    { expression: 'stages.lint.exitCode', passed: false }
  ]
}

export const desktop = defineFixture({
  width: 640,
  render: () => <PipelineGateDialog request={request} target={{ kind: 'local' }} />
})
export const narrow = defineFixture({
  width: 360,
  render: () => <PipelineGateDialog request={request} target={{ kind: 'local' }} />
})
