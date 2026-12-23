import { defineFixture } from '../../component-fixtures/component-fixture'
import type { GitLabPipelineJob } from '../../../../shared/gitlab/gitlab-types'
import { PipelineJobRow } from './gitlab-item-dialog-parts'

const JOB: GitLabPipelineJob = {
  id: 48211,
  name: 'trace',
  stage: 'test',
  status: 'failed',
  webUrl: 'https://gitlab.example.com/acme/app/-/jobs/48211',
  duration: 12
}

// glab stderr quotes the request URL. Encoded project paths have no spaces or hyphens.
const JOB_LOG_ERROR =
  'Failed to load the job log: Get "https://gitlab.example.com/api/v4/projects/acme_platform%2Fbilling_reconciliation_worker%2Fpackages%2Fledger_snapshots/jobs/48211/trace": dial tcp: lookup gitlab.example.com: no such host'

export const longJobLogError = defineFixture({
  width: 640,
  render: () => (
    <PipelineJobRow
      job={JOB}
      expanded
      retrying={false}
      traceState={{ loading: false, error: JOB_LOG_ERROR }}
      onToggleTrace={() => {}}
      onRetry={() => {}}
    />
  )
})
