import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { DefaultBranchChecksView } from './default-branch-checks'
import type {
  BranchTipChecks,
  PRCheckRunDetails
} from '../../../../../../shared/github/checks/check-types'

// Synthetic data only: invented check names and commit.
const data: BranchTipChecks = {
  sha: '0bedb528d74aaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  url: 'https://example.com/commit/0bedb52',
  repository: { owner: 'example', repo: 'sample' },
  checks: [
    { name: 'checks', status: 'completed', conclusion: 'success', url: 'https://example.com/1' },
    { name: 'full-suite (1/2)', status: 'in_progress', conclusion: 'pending', url: null },
    {
      name: 'full-suite (2/2)',
      status: 'completed',
      conclusion: 'failure',
      url: 'https://example.com/3',
      checkRunId: 3
    }
  ]
}

const details: PRCheckRunDetails = {
  name: 'full-suite (2/2)',
  status: 'completed',
  conclusion: 'failure',
  url: 'https://example.com/3',
  detailsUrl: 'https://example.com/3',
  startedAt: null,
  completedAt: null,
  title: 'Suite failed',
  summary: '2 tests failed in the sample suite.',
  text: null,
  annotations: [],
  jobs: []
}

function Section({ error }: { error?: string }): React.JSX.Element {
  return (
    <div className="bg-sidebar px-4 py-6 text-foreground">
      <div className="text-sm font-medium">On the default branch</div>
      <div className="mt-1 text-xs text-muted-foreground">
        Switch to a feature branch before creating a PR.
      </div>
      <DefaultBranchChecksView
        branch="main"
        data={error ? undefined : data}
        error={error}
        onLoadCheckDetails={async () => details}
      />
    </div>
  )
}

export const withChecks = defineFixture({ width: 360, render: () => <Section /> })
export const withError = defineFixture({
  width: 360,
  render: () => <Section error="network unreachable" />
})
