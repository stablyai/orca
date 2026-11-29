import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ChecksList } from './checks-list'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'

// Synthetic data only: invented check names, machine names and URLs.
const checks: PRCheckDetail[] = [
  { name: 'unit tests', status: 'completed', conclusion: 'failure', url: 'https://example.com/1' },
  { name: 'build (macos)', status: 'in_progress', conclusion: 'pending' },
  { name: 'lint', status: 'completed', conclusion: 'success', url: 'https://example.com/3' },
  { name: 'typecheck', status: 'completed', conclusion: 'success', url: 'https://example.com/4' },
  {
    name: 'build (linux)',
    status: 'completed',
    conclusion: 'success',
    url: 'https://example.com/5'
  }
]
const pipeline: PRCheckDetail = {
  name: 'Pipeline',
  status: 'completed',
  conclusion: 'failure',
  url: 'https://example.com/pipeline'
}
const wslError =
  "Could not load from this computer: WSL distro 'Ubuntu' is not running. Retry, or open a terminal in it, to start it."
const remoteError =
  'Could not load from dev-box-2: glab: 401 Unauthorized. Run glab auth login on that machine.'
const longError = `Could not load from dev-box-2: ${'request to https://gitlab.example.com/api/v4/projects/sample%2Fproject/merge_requests/42/pipelines failed: socket hang up; '.repeat(4)}`

function Panel({
  error,
  pipelineCheck = null
}: {
  error: string | null
  pipelineCheck?: PRCheckDetail | null
}): React.JSX.Element {
  return (
    <div className="bg-sidebar text-foreground">
      <ChecksList
        checks={checks}
        pipelineCheck={pipelineCheck}
        checksError={error}
        checksLoading={false}
        checkDetailsContextKey="fixture"
        worktreeId="fixture-worktree"
      />
    </div>
  )
}

export const wslWide = defineFixture({ width: 420, render: () => <Panel error={wslError} /> })
export const wslNarrow = defineFixture({ width: 280, render: () => <Panel error={wslError} /> })
export const remoteNarrow = defineFixture({
  width: 280,
  render: () => <Panel error={remoteError} />
})
export const longErrorNarrow = defineFixture({
  width: 280,
  render: () => <Panel error={longError} />
})
export const gitLabPipeline = defineFixture({
  width: 340,
  render: () => <Panel error={remoteError} pipelineCheck={pipeline} />
})
export const collapsed = defineFixture({
  width: 340,
  render: () => <Panel error={wslError} />,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.click()
  }
})
export const fresh = defineFixture({ width: 340, render: () => <Panel error={null} /> })
