// An agent's people list (the Share dialog's and Settings › Sharing's): a row per person with access,
// and the Add field's suggestions.
import { createContext, useContext } from 'react'
import { Ellipsis, Mail, Search, Trash2, UserPlus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BotOwnerAvatar } from '../connectors/bot-connector-people'
import {
  teamSharePersonName,
  teamSharePersonWaiting,
  teamShareResendable,
  teamShareWaitingStatus,
  type TeamShareOwner,
  type TeamSharePerson,
  type TeamShareSuggestion
} from './bot-team-share-people'

/** Where the person rows sit: in the Share dialog, or in a settings inset group. */
export const TeamShareRowsInset = createContext(false)

function PersonAvatar(): React.JSX.Element {
  return (
    <span className="size-8 shrink-0">
      <BotOwnerAvatar iconClassName="size-4" />
    </span>
  )
}

function RowShell({
  avatar,
  name,
  subline,
  trailing,
  muted = false
}: {
  avatar: React.ReactNode
  name: string
  subline: string
  trailing: React.ReactNode
  /** Greyed out: asked, not in yet. */
  muted?: boolean
}): React.JSX.Element {
  return (
    <li
      className={cn(
        'flex min-h-12 items-center gap-3 py-1.5',
        useContext(TeamShareRowsInset) ? 'pr-2.5 pl-3' : 'px-6'
      )}
    >
      <span className={cn('flex shrink-0', muted && 'opacity-50')}>{avatar}</span>
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            'truncate text-[13px] leading-5 font-medium',
            muted && 'text-muted-foreground'
          )}
        >
          {name}
        </div>
        <div className="truncate text-xs leading-4 text-muted-foreground">{subline}</div>
      </div>
      <div className="flex shrink-0 items-center">{trailing}</div>
    </li>
  )
}

export function TeamShareOwnerRow({ owner }: { owner: TeamShareOwner }): React.JSX.Element {
  const t = useTranslate()
  return (
    <RowShell
      avatar={<PersonAvatar />}
      name={t('bots.teamShare.you', '{{name}} (you)', { name: owner.name })}
      subline={owner.email}
      trailing={
        <span className="pr-1 text-xs text-muted-foreground">
          {t('bots.teamShare.owner', 'Owner')}
        </span>
      }
    />
  )
}

export function TeamSharePersonRow({
  person,
  onRemove,
  onResend,
  onShareAgain
}: {
  person: TeamSharePerson
  onRemove: (person: TeamSharePerson) => void
  /** Only a row whose invite email can go out offers Resend. */
  onResend?: (person: TeamSharePerson) => void
  /** Only a declined account's row offers Share again. */
  onShareAgain?: (person: Extract<TeamSharePerson, { kind: 'account' }>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = teamSharePersonName(person)
  // Someone with access shows their email; anyone else, only where they stand.
  const subline = teamSharePersonWaiting(person)
    ? teamShareWaitingStatus(person, t)
    : person.viewOnly
      ? t('bots.teamShare.viewOnlyDetail', 'View only · {{detail}}', { detail: person.email })
      : person.email
  const removeLabel = t('bots.teamShare.remove', 'Remove')
  const answer = person.kind === 'account' ? (person.answer ?? 'accepted') : null
  const trailing =
    answer === 'pending' || answer === 'declined' ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('bots.teamShare.personActions', 'Actions for {{name}}', { name })}
          >
            <Ellipsis className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {teamShareResendable(person) && onResend ? (
            <DropdownMenuItem onSelect={() => onResend(person)}>
              <Mail />
              {t('bots.teamShare.resendInvite', 'Resend invite')}
            </DropdownMenuItem>
          ) : null}
          {answer === 'declined' && person.kind === 'account' && onShareAgain ? (
            <DropdownMenuItem onSelect={() => onShareAgain(person)}>
              <UserPlus />
              {t('bots.teamShare.shareAgain', 'Share again')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem variant="destructive" onSelect={() => onRemove(person)}>
            <Trash2 />
            {removeLabel}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : person.kind === 'invite' && onResend ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('bots.teamShare.inviteActions', 'Invite actions for {{name}}', { name })}
          >
            <Ellipsis className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onResend(person)}>
            <Mail />
            {t('bots.teamShare.resendInvite', 'Resend invite')}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => onRemove(person)}>
            <Trash2 />
            {removeLabel}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('bots.teamShare.removePerson', 'Remove {{name}}', { name })}
            onClick={() => onRemove(person)}
          >
            <X className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">{removeLabel}</TooltipContent>
      </Tooltip>
    )
  return (
    <RowShell
      avatar={<PersonAvatar />}
      name={name}
      subline={subline}
      trailing={trailing}
      muted={teamSharePersonWaiting(person)}
    />
  )
}

/** The owner, then everyone the agent is shared with. */
export function TeamSharePeopleList({
  owner,
  people,
  onRemove,
  onResend,
  onShareAgain,
  className
}: {
  owner: TeamShareOwner | null
  people: readonly TeamSharePerson[]
  onRemove: (person: TeamSharePerson) => void
  onResend: (person: TeamSharePerson) => void
  onShareAgain: (person: Extract<TeamSharePerson, { kind: 'account' }>) => void
  className?: string
}): React.JSX.Element {
  return (
    <ul data-inset-row={useContext(TeamShareRowsInset) ? '' : undefined} className={className}>
      {owner ? <TeamShareOwnerRow owner={owner} /> : null}
      {people.map((person) => (
        <TeamSharePersonRow
          key={person.key}
          person={person}
          onRemove={onRemove}
          onResend={onResend}
          onShareAgain={onShareAgain}
        />
      ))}
    </ul>
  )
}

export function TeamShareSuggestionOption({
  id,
  suggestion,
  active,
  onPick,
  onHover
}: {
  id: string
  suggestion: TeamShareSuggestion
  active: boolean
  onPick: () => void
  onHover: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      // Keep focus in the field, so typing goes on after a pointer pick.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPick}
      onMouseMove={onHover}
      className={cn(
        'flex cursor-default items-center gap-2.5 rounded-md px-2 py-1.5',
        active && 'bg-black/8 dark:bg-white/14'
      )}
    >
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Mail className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px] leading-5">
        {t('bots.teamShare.invite', 'Invite {{email}}', { email: suggestion.email })}
      </span>
    </div>
  )
}

export function TeamShareNoMatch({
  query,
  reason = null
}: {
  query: string
  /** Why the typed person can't be added, when that is known. */
  reason?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="status" className="flex items-center gap-2.5 rounded-md px-2 py-1.5">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Search className="size-3.5" />
      </span>
      <span
        className={cn(
          'text-[13px] leading-5 text-muted-foreground',
          reason ? 'min-w-0' : 'truncate'
        )}
      >
        {reason ?? t('bots.teamShare.noMatch', 'No match for {{query}}', { query })}
      </span>
    </div>
  )
}
