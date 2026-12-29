import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { terminalPendingReason } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { NewTabAgentMenuRow } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { customAgentMenuRow, launchableCustomAgents } from './custom-agent-menu-rows'

export function CustomAgentMenuItems({
  rows,
  detectedIds,
  executionHostId,
  terminalPending,
  disabled,
  runLaunch
}: {
  rows: readonly NewTabAgentMenuRow[]
  detectedIds: readonly TuiAgent[] | null
  executionHostId: string | undefined
  terminalPending?: boolean
  disabled: boolean
  runLaunch: (row: NewTabAgentMenuRow) => unknown
}): React.JSX.Element | null {
  const t = useTranslate()
  const customAgents = useAppStoreKey('settings', (settings) => settings?.customTuiAgents)
  if (executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const launchable = launchableCustomAgents(customAgents, detectedIds, rows, executionHostId)
  if (launchable.length === 0) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      {launchable.map((custom) => {
        const row = customAgentMenuRow(custom, rows, LOCAL_EXECUTION_HOST_ID)
        const pendingReason = terminalPendingReason(terminalPending, row, t)
        return (
          <DropdownMenuItem
            key={custom.id}
            variant="launch"
            disabled={disabled || Boolean(pendingReason)}
            aria-description={pendingReason}
            title={custom.command}
            onSelect={(event) => {
              if (runLaunch(row) === false) {
                event.preventDefault()
              }
            }}
          >
            <AgentIcon agent={custom.agent} size={14} />
            <span className="min-w-0 flex-1 truncate">{custom.name}</span>
            {pendingReason ? (
              <span className="min-w-0 shrink truncate text-xs text-muted-foreground">
                {pendingReason}
              </span>
            ) : (
              <span className="max-w-32 truncate font-mono text-xs font-normal text-muted-foreground">
                {custom.command}
              </span>
            )}
          </DropdownMenuItem>
        )
      })}
    </>
  )
}
