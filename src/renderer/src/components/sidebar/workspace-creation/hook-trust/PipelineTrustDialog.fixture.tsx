import { defineFixture } from '@/component-fixtures/component-fixture'
import { PipelineTrustDialog, type PipelineTrustRequest } from './PipelineTrustDialog'

const request: PipelineTrustRequest = {
  type: 'pipelineTrustRequested',
  repo: 'id:fixture',
  pipelineId: 'review',
  hash: 'a'.repeat(64),
  definition: {
    version: 1,
    id: 'review',
    name: 'Implement and verify',
    limits: { maxDurationMin: 60 },
    inputs: { task: { type: 'string', required: false, default: 'fix-login' } },
    stages: [
      {
        id: 'implement',
        type: 'agent',
        needs: [],
        agent: 'claude',
        model: 'sonnet',
        effort: 'high',
        permission: 'full-access',
        worktree: 'current',
        prompt: 'Implement {{inputs.task}}, then report completion.',
        account: 'work'
      },
      {
        id: 'verify',
        type: 'command',
        needs: ['implement'],
        run: 'pnpm check:changed',
        timeoutMin: 10,
        onFailure: { fixWith: 'implement', maxAttempts: 2 }
      },
      {
        id: 'release-gate',
        type: 'gate',
        needs: ['verify'],
        auto: ['stages.verify.exitCode == 0'],
        manual: { when: 'always' }
      }
    ]
  }
}

export const desktop = defineFixture({
  width: 640,
  render: () => <PipelineTrustDialog request={request} target={{ kind: 'local' }} />
})
export const narrow = defineFixture({
  width: 360,
  render: () => <PipelineTrustDialog request={request} target={{ kind: 'local' }} />
})
