import { Check, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { agentCliUpdateHostTarget } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import {
  agentCliUpdateHostRows,
  agentCliUpdateStartable,
  type AgentCliUpdateHost
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import { AgentCliUpdateFooter } from './AgentCliUpdateFooter'
import {
  AGENT_CLI_UPDATE_ICON_BTN,
  AgentCliUpdateListRow,
  copyAgentCliUpdateCommand,
  type AgentCliUpdateRow
} from './AgentCliUpdateListRow'

export { copyAgentCliUpdateCommand, type AgentCliUpdateRow }

export function agentCliUpdateRows(hostKey: string, host: AgentCliUpdateHost): AgentCliUpdateRow[] {
  return agentCliUpdateHostRows(host).map((row) => ({ hostKey, ...row }))
}

export type AgentCliUpdateGroup = {
  hostKey: string
  /** Null when every row is on this computer and no other host is added, so no host heading is needed. */
  label: string | null
  rows: readonly AgentCliUpdateRow[]
}

export function runAgentCliUpdateRow(row: AgentCliUpdateRow): void {
  void useAppStore.getState().runAgentCliUpdate(agentCliUpdateHostTarget(row.hostKey), row.agent)
}

/** The status bar popover's CLI updates body: anchored header, bounded scroll list, and batch footer. */
export function AgentCliUpdateList({
  groups,
  onUpdate,
  onUpdateAll,
  onRetryFailed,
  onDismiss
}: {
  groups: readonly AgentCliUpdateGroup[]
  onUpdate: (row: AgentCliUpdateRow) => void
  onUpdateAll: () => void
  onRetryFailed?: () => void
  onDismiss?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const nonEmptyGroups = groups.filter((group) => group.rows.length > 0)
  const rows = nonEmptyGroups.flatMap((group) => group.rows)
  const multiHost = nonEmptyGroups.length > 1
  const thisComputer = t('agentCliUpdate.thisComputer', 'This computer')
  const subtitle =
    rows.length === 0
      ? thisComputer
      : multiHost
        ? t('agentCliUpdate.machinesCount', '{{count}} machines', {
            count: nonEmptyGroups.length,
            defaultValue_one: '{{count}} machine'
          })
        : (nonEmptyGroups[0]?.label ?? thisComputer)

  const retryable = rows.filter((row) => row.run?.phase === 'failed' && !row.update?.message)
  const startable = rows.filter(
    (row) => agentCliUpdateStartable(row) && row.run?.phase !== 'failed'
  )
  const showFooter = startable.length > 1 || retryable.length > 1

  return (
    <div className="flex flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 pt-3 pe-3 pb-2 ps-3.5">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="text-[13px] font-semibold tracking-[-0.01em] whitespace-nowrap text-foreground">
            {t('agentCliUpdate.popoverTitle', 'CLI updates')}
          </span>
          <span title={subtitle} className="truncate text-2xs text-muted-foreground">
            {subtitle}
          </span>
        </div>
        {onDismiss ? (
          <button
            type="button"
            aria-label={t('agentCliUpdate.dismiss', 'Dismiss')}
            title={t('agentCliUpdate.dismissShortcut', 'Dismiss (Esc)')}
            className={cn(AGENT_CLI_UPDATE_ICON_BTN, 'size-6 rounded-md')}
            onClick={onDismiss}
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <div className="flex items-center gap-2 pt-1.5 pe-3 pb-3 ps-3.5">
          <span className="inline-flex size-4 shrink-0 items-center justify-center text-status-success">
            <Check className="size-3.5" />
          </span>
          <span className="text-[12.5px] text-muted-foreground">
            {t('agentCliUpdate.allUpToDate', 'All CLIs up to date')}
          </span>
        </div>
      ) : (
        <>
          <div className="max-h-[min(312px,50vh)] overflow-y-auto px-1.5 pt-0.5 pb-2.5 scrollbar-sleek">
            {nonEmptyGroups.map((group, groupIndex) => {
              const hostHeading = group.label ?? thisComputer
              return (
                <div key={group.hostKey}>
                  {multiHost ? (
                    <div
                      title={hostHeading}
                      className={cn(
                        'truncate px-2 pb-1 text-[10.5px] font-medium text-muted-foreground',
                        groupIndex === 0 ? 'pt-0.5' : 'pt-2.5'
                      )}
                    >
                      {hostHeading}
                    </div>
                  ) : null}
                  {group.rows.map((row) => (
                    <AgentCliUpdateListRow
                      key={`${group.hostKey}:${row.agent}`}
                      row={row}
                      hostLabel={group.label}
                      onUpdate={onUpdate}
                    />
                  ))}
                </div>
              )
            })}
          </div>

          {showFooter ? (
            <AgentCliUpdateFooter
              updateCount={startable.length}
              retryCount={retryable.length}
              onUpdateAll={onUpdateAll}
              onRetryFailed={() => (onRetryFailed ? onRetryFailed() : retryable.forEach(onUpdate))}
              onDismiss={onDismiss}
            />
          ) : null}
        </>
      )}
    </div>
  )
}
