import { useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getTranslatedExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import type { Bot } from '../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { BotAvatar } from './BotAvatar'
import { BotPickRow } from './BotPickList'
import { useBotHostLabel } from './use-bot-host-label'

export function BotGroupMemberRow({
  bot,
  purpose,
  on,
  pop,
  disabled,
  hostLabel,
  describedBy,
  onToggle
}: {
  bot: Bot
  purpose: string | null
  on: boolean
  pop: boolean
  disabled: boolean
  hostLabel?: string
  /** Why it can't be picked. */
  describedBy?: string
  onToggle: () => void
}): React.JSX.Element {
  return (
    <BotPickRow
      role="checkbox"
      aria-checked={on}
      aria-label={hostLabel ? [bot.name, purpose, hostLabel].filter(Boolean).join(' ') : undefined}
      disabled={disabled}
      aria-describedby={describedBy}
      // A pointer pick leaves focus in the name field, so its Tab suggestion still works.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
      picture={<BotAvatar bot={bot} className="size-6 rounded-md text-xs" />}
      name={bot.name}
      detail={purpose}
      on={on}
      pop={pop}
      indicator="checkbox"
    />
  )
}

function useMemberHost(hostId: ExecutionHostId): string {
  const t = useTranslate()
  const remote = useBotHostLabel(hostId)
  // Matches the dialog's own words ("…at least one bot on this computer").
  return hostId === LOCAL_EXECUTION_HOST_ID
    ? t('bots.groups.thisComputer', 'This computer')
    : (remote ?? getTranslatedExecutionHostLabel(hostId, t))
}

export function BotGroupMemberHostGroup({
  hostId,
  showLabel,
  renderMembers
}: {
  hostId: ExecutionHostId
  showLabel: boolean
  renderMembers: (hostLabel?: string) => React.ReactNode
}): React.JSX.Element {
  const host = useMemberHost(hostId)
  const labelId = useId()
  return (
    <div
      role={showLabel ? 'group' : undefined}
      aria-labelledby={showLabel ? labelId : undefined}
      className="shrink-0 space-y-0.5"
    >
      {showLabel ? (
        <div
          id={labelId}
          className="truncate px-2 pt-1 pb-0.5 text-2xs font-medium text-muted-foreground"
        >
          {host}
        </div>
      ) : null}
      {renderMembers(showLabel ? host : undefined)}
    </div>
  )
}
