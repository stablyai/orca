import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import { normalizeUsagePercentageDisplay } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ProviderSegment } from '@/components/status-bar/usage/StatusBarProviderSegment'
import { claudeBoundGroupId } from './group-header-detail-lines'

export { groupHeaderDetailLines } from './group-header-detail-lines'
import { useProjectGroupClaudeAccount } from './project-group-claude-account'

/** Usage of the Claude account a group runs on, under the group's name, as the status bar shows it. */
export function GroupClaudeAccountLine({ row }: { row: GroupHeaderRow }): React.JSX.Element | null {
  const groupId = claudeBoundGroupId(row)
  return groupId ? <BoundGroupUsage groupId={groupId} /> : null
}

function BoundGroupUsage({ groupId }: { groupId: string }): React.JSX.Element {
  const account = useProjectGroupClaudeAccount(groupId, 'local')
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  return (
    // Why h-4: the row's height is estimated from one fixed line.
    <div className="flex h-4 min-w-0 items-center overflow-hidden whitespace-nowrap text-xs font-normal text-muted-foreground">
      {/* Why compact: the sidebar has no room for the status bar's mini bar. */}
      <ProviderSegment p={account?.usage ?? null} compact display={display} />
    </div>
  )
}

/** The Claude account a group runs on, beside the group's name; an email shows without its domain. */
export function GroupClaudeAccountName({ row }: { row: GroupHeaderRow }): React.JSX.Element | null {
  const groupId = claudeBoundGroupId(row)
  return groupId ? <BoundGroupAccountName groupId={groupId} /> : null
}

function BoundGroupAccountName({ groupId }: { groupId: string }): React.JSX.Element | null {
  const label = useProjectGroupClaudeAccount(groupId, 'local')?.label
  if (!label) {
    return null
  }
  const at = label.indexOf('@')
  return (
    // Why shrink-[100]: the group's own name keeps its width; the account gives way first.
    <span
      data-project-group-claude-account=""
      title={label}
      className="min-w-0 shrink-[100] truncate text-xs font-normal leading-4 text-muted-foreground"
    >
      {at > 0 ? label.slice(0, at) : label}
    </span>
  )
}
