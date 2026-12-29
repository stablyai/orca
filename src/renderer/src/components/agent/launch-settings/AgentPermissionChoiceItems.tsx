// @protected-copy scope=file
// What a permission choice does: a language pack must never misstate it.
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { Settings, Terminal } from 'lucide-react'
import type { AgentPermissionChoice } from '../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { DropdownMenuSeparator } from '../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import {
  NativeChatPermissionModeItems,
  NativeChatPermissionModeName
} from '../../native-chat/session/options/controls/NativeChatPermissionModePicker'
import { PermissionChoiceRadioItem } from '../../native-chat/session/options/controls/PermissionChoiceRadioItem'

function ownDescription(chatOwnSupported: boolean, t: Translate = translate): string {
  if (!chatOwnSupported) {
    return t(
      'settings.agents.permissionOwnLegacyDescription',
      'Orca adds no permission flag in terminals; chats use Settings → Chat & voice → Chat UI.'
    )
  }
  return t(
    'settings.agents.permissionOwnDescription',
    'Terminals and chats follow the agent’s own permission settings.'
  )
}

/** What a saved choice runs as now: Full access shows as Ask while the team blocks it. */
export function useShownPermissionChoice(): <T extends AgentPermissionChoice | null | undefined>(
  choice: T
) => T | 'ask' {
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.agentFullAccess)
  return (choice) => (blocked && choice === 'full-access' ? 'ask' : choice)
}

/** For a menu that offers only Full access or the agent's own settings. While the team blocks Full
 *  access, a choice saved in it shows as a selected Ask; picking that leaves the saved choice alone. */
export function useFullAccessOrOwnMenu(saved: AgentPermissionChoice | '' | null): {
  value: AgentPermissionChoice | ''
  choices: readonly AgentPermissionChoice[]
} {
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.agentFullAccess)
  if (!blocked) {
    return { value: saved ?? '', choices: ['full-access', 'own'] }
  }
  return saved === 'full-access'
    ? { value: 'ask', choices: ['ask', 'own'] }
    : { value: saved ?? '', choices: ['own'] }
}

/** A choice's name as the chat picker shows it; own gets a terminal icon. */
export function AgentPermissionChoiceName({
  choice,
  ownLabel,
  ownIcon = 'terminal',
  truncate
}: {
  choice: AgentPermissionChoice
  ownLabel: string
  ownIcon?: 'terminal' | 'settings'
  truncate?: boolean
}): React.JSX.Element {
  const shown = useShownPermissionChoice()(choice)
  if (shown !== 'own') {
    return <NativeChatPermissionModeName mode={shown} truncate={truncate} />
  }
  const Icon = ownIcon === 'settings' ? Settings : Terminal
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {truncate ? <span className="truncate">{ownLabel}</span> : <span>{ownLabel}</span>}
    </span>
  )
}

/** The chat picker's items, with the agent's own settings after a separator. */
export function AgentPermissionChoiceItems({
  choices,
  agent,
  ownLabel,
  chatOwnSupported,
  disabled,
  onSelect
}: {
  choices: readonly AgentPermissionChoice[]
  agent?: string
  ownLabel: string
  chatOwnSupported: boolean
  disabled?: boolean
  onSelect: (choice: AgentPermissionChoice) => void
}): React.JSX.Element {
  const t = useTranslate()
  const fullAccessBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.agentFullAccess)
  const modes = choices
    .filter((choice) => choice !== 'own')
    .filter((mode) => !(fullAccessBlocked && mode === 'full-access'))
  return (
    <>
      <NativeChatPermissionModeItems
        modes={modes}
        agent={agent}
        disabled={disabled}
        onSelect={onSelect}
      />
      {choices.includes('own') ? (
        <>
          {modes.length > 0 ? <DropdownMenuSeparator /> : null}
          <PermissionChoiceRadioItem
            value="own"
            description={ownDescription(chatOwnSupported, t)}
            disabled={disabled}
            onSelect={() => onSelect('own')}
          >
            <AgentPermissionChoiceName choice="own" ownLabel={ownLabel} />
          </PermissionChoiceRadioItem>
        </>
      ) : null}
    </>
  )
}

/** Compact "Default" badge for a permission that follows Settings → Agents, with an optional tooltip. */
export function PermissionDefaultBadge({
  label,
  tooltip,
  size = 'sm',
  disabled,
  onClick
}: {
  label: string
  tooltip?: string
  size?: 'sm' | 'md'
  disabled?: boolean
  onClick?: () => void
}): React.JSX.Element {
  const baseClass =
    size === 'md'
      ? 'inline-flex h-5 shrink-0 items-center rounded border border-input px-1.5 text-[11px] font-medium leading-4 text-muted-foreground'
      : 'inline-flex h-4 shrink-0 items-center rounded border border-input px-[5px] text-[10.5px] font-medium leading-4 text-muted-foreground'
  const badge = onClick ? (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-description={tooltip}
      className={cn(
        baseClass,
        'transition-colors hover:border-foreground/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none'
      )}
    >
      {label}
    </button>
  ) : (
    <span className={baseClass}>{label}</span>
  )
  if (!tooltip) {
    return badge
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent side="top" className="max-w-[260px]">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
