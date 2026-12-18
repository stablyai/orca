import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import StatusIndicator from './StatusIndicator'

const ALL_STATUSES: WorktreeStatus[] = [
  'working',
  'monitoring',
  'permission',
  'failed',
  'interrupted',
  'unconfirmed',
  'done',
  'active',
  'inactive'
]

function StatusGrid(): React.JSX.Element {
  return (
    <ul className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs">
      {ALL_STATUSES.map((status) => (
        <li key={status} className="flex items-center gap-2">
          <StatusIndicator status={status} showTooltip={false} />
          <span className="text-muted-foreground">
            {status} · {getWorktreeStatusLabel(status)}
          </span>
        </li>
      ))}
    </ul>
  )
}

export const allStatuses = defineFixture({ width: 420, render: () => <StatusGrid /> })
