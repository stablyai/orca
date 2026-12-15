import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { makeWorktree } from '../../../sidebar/worktree-card-slot-fixture-seeds'
import type { ParentPrChecksRow } from '../../hosted-review/folder-checks/parent-pr-checks-row-types'
import { ChildWorktreeChecksView } from './child-worktree-checks'

// Synthetic data only: invented worktrees, PRs and checks.
const NOW = 1_700_000_000_000

function row(
  name: string,
  number: number,
  title: string,
  overrides: Partial<ParentPrChecksRow>
): ParentPrChecksRow {
  return {
    id: name,
    refreshIdentity: name,
    worktree: makeWorktree({ id: name, name, agents: [] }, NOW),
    repo: null,
    branch: `user/${name}`,
    status: 'success',
    group: 'passing',
    checkTone: 'success',
    title,
    reviewNumber: number,
    reviewLabel: `#${number}`,
    reviewUrl: `https://example.com/pull/${number}`,
    reviewState: 'open',
    reviewStatus: null,
    provider: 'github',
    summary: 'All checks passing',
    detailNames: [],
    checks: [],
    isRefreshing: false,
    hasLinkedReview: true,
    ...overrides
  }
}

const rows = [
  row('parser-fix', 41, 'Fix the sample parser', {
    status: 'failing',
    group: 'needsAttention',
    checkTone: 'failure',
    summary: '1 failing',
    detailNames: ['unit (2/2)'],
    checks: [
      { name: 'lint', status: 'completed', conclusion: 'success', url: null },
      { name: 'unit (2/2)', status: 'completed', conclusion: 'failure', url: null }
    ]
  }),
  row('docs-pass', 42, 'Reword the sample docs', {
    summary: 'All checks passing',
    checks: [{ name: 'lint', status: 'completed', conclusion: 'success', url: null }]
  })
]

function Section(): React.JSX.Element {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(['parser-fix']))
  return (
    <div className="bg-background text-foreground">
      <ChildWorktreeChecksView
        rows={rows}
        noPrCount={1}
        expandedRowIds={expanded}
        isRefreshing={false}
        onToggle={(id) =>
          setExpanded((current) => {
            const next = new Set(current)
            if (!next.delete(id)) {
              next.add(id)
            }
            return next
          })
        }
        onRefresh={() => {}}
        onOpenTab={() => {}}
        onLoadCheckDetails={async () => null}
      />
    </div>
  )
}

export const withChildren = defineFixture({ width: 360, render: () => <Section /> })
