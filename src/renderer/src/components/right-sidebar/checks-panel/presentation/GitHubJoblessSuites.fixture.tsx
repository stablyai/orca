import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import { ChecksList } from './checks-list'

// Actual production mapping results; public suite identifiers/links are replaced with seeded labels.
const before: PRCheckDetail[] = []
const after: PRCheckDetail[] = [
  {
    name: 'GitHub Actions #1001',
    status: 'completed',
    conclusion: 'failure',
    url: 'https://example.com/checks/1001'
  },
  {
    name: 'GitHub Actions #1002',
    status: 'completed',
    conclusion: 'failure',
    url: 'https://example.com/checks/1002'
  },
  {
    name: 'GitHub Actions #1003',
    status: 'completed',
    conclusion: 'failure',
    url: 'https://example.com/checks/1003'
  },
  {
    name: 'GitHub Actions #1004',
    status: 'completed',
    conclusion: 'failure',
    url: 'https://example.com/checks/1004'
  },
  {
    name: 'GitHub Actions #1005',
    status: 'completed',
    conclusion: 'failure',
    url: 'https://example.com/checks/1005'
  },
  {
    name: 'GitHub Actions #1006',
    status: 'completed',
    conclusion: 'failure',
    url: 'https://example.com/checks/1006'
  }
]
function Panel({ checks }: { checks: PRCheckDetail[] }): React.JSX.Element {
  return (
    <div className="h-[400px] overflow-auto scrollbar-sleek bg-sidebar text-foreground">
      <ChecksList
        checks={checks}
        checksError={null}
        checksLoading={false}
        checkDetailsContextKey="backend-proof"
        worktreeId="seeded-worktree"
      />
    </div>
  )
}
export const beforeFix = defineFixture({ width: 480, render: () => <Panel checks={before} /> })
export const afterFix = defineFixture({ width: 480, render: () => <Panel checks={after} /> })
