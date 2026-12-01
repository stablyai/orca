import { useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getTranslatedExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import type { Bot } from '../../../../shared/bot-types'
import type { BotSearchRange } from '../../../../shared/bots/bot-sidebar-search'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { BotAvatar } from './BotAvatar'
import { BotPickRow } from './BotPickList'
import type { BotPickSearch } from './use-bot-pick-search'
import { useBotHostLabel } from './use-bot-host-label'

export function BotGroupMemberRow({
  bot,
  pickKey,
  purpose,
  nameRanges,
  detailRanges,
  active,
  optionProps,
  on,
  pop,
  disabled,
  showHost,
  hostLabel,
  compact,
  describedBy,
  onToggle
}: {
  bot: Bot
  pickKey?: string
  purpose: string | null
  nameRanges?: readonly BotSearchRange[]
  detailRanges?: readonly BotSearchRange[]
  active?: boolean
  optionProps?: ReturnType<BotPickSearch<Bot>['optionProps']>
  on: boolean
  pop: boolean
  disabled: boolean
  /** Bots span more than one computer: say which one this is. */
  showHost: boolean
  hostLabel?: string
  compact: boolean
  /** Why it can't be picked. */
  describedBy?: string
  onToggle: () => void
}): React.JSX.Element {
  return (
    <BotPickRow
      pickKey={pickKey}
      active={active}
      aria-label={hostLabel ? [bot.name, purpose, hostLabel].filter(Boolean).join(' ') : undefined}
      aria-describedby={describedBy}
      picture={
        <BotAvatar
          bot={bot}
          className={compact ? 'size-6 rounded-md text-xs' : 'size-7 rounded-lg text-sm'}
        />
      }
      name={bot.name}
      nameRanges={nameRanges}
      detail={purpose}
      detailRanges={detailRanges}
      on={on}
      pop={pop}
      indicator={compact ? 'checkbox' : 'badge'}
      trailing={showHost ? <MemberHost hostId={bot.hostId} /> : null}
      {...(optionProps ?? {
        role: 'checkbox',
        'aria-checked': on,
        disabled,
        // A pointer pick leaves focus in the name field, so its Tab suggestion still works.
        onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
        onClick: onToggle
      })}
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

function MemberHost({ hostId }: { hostId: ExecutionHostId }): React.JSX.Element {
  const host = useMemberHost(hostId)
  return <span className="max-w-32 shrink-0 truncate text-xs text-muted-foreground">{host}</span>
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
      className="shrink-0"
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
