import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import StatusIndicator from './StatusIndicator'

const STATUSES: WorktreeStatus[] = [
  'active',
  'working',
  'monitoring',
  'permission',
  'failed',
  'interrupted',
  'unconfirmed',
  'done',
  'inactive'
]

export const allStatuses = defineFixture({
  width: 260,
  render: () => (
    <ul className="grid grid-cols-2 gap-2 text-xs">
      {STATUSES.map((status) => (
        <li key={status} className="flex items-center gap-2">
          <StatusIndicator status={status} showTooltip={false} />
          <span className="text-muted-foreground">{status}</span>
        </li>
      ))}
    </ul>
  )
})

export const approvalVersusQuestion = defineFixture({
  width: 260,
  render: () => (
    <ul className="flex flex-col gap-2 text-xs">
      <li className="flex items-center gap-2">
        <StatusIndicator status="permission" approval showTooltip={false} />
        <span className="text-muted-foreground">Needs approval</span>
      </li>
      <li className="flex items-center gap-2">
        <StatusIndicator status="permission" showTooltip={false} />
        <span className="text-muted-foreground">Needs your answer</span>
      </li>
    </ul>
  )
})
