// A person on an agent's People tab, drawn on the connector row: the same actions on right-click and ⋯.
import { Fragment, useState } from 'react'
import { Ellipsis, Mail, Trash2, UserPlus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ConnectorAvatar } from '@/components/ConnectorAvatar'
import { cn } from '@/lib/class-names'
import type { BotTeamShareList } from '../team-share/use-bot-team-share-list'
import { teamSharePersonWaiting, type TeamSharePerson } from '#shared/bots/sharing/bot-share-people'
import {
  nameWithEmail,
  teamSharePersonName,
  teamSharePersonRole,
  teamShareResendable,
  teamShareWaitingStatus
} from '../team-share/bot-team-share-people'
import { LevelChoices, personLevel } from '../team-share/BotTeamShareLevels'
import { BotConnectorPageRow } from '../connectors/BotConnectorPageRow'

export function WaitingPersonRow({
  agent,
  person,
  email,
  list
}: {
  agent: string
  person: TeamSharePerson
  email: string
  list: BotTeamShareList
}): React.JSX.Element {
  const t = useTranslate()
  const declined = person.kind === 'account' && person.answer === 'declined' && !person.blocked
  const level = personLevel(t, agent, person, list)
  const remove: PersonAction = {
    key: 'remove',
    label: t('bots.teamShare.remove', 'Remove'),
    icon: <Trash2 />,
    destructive: true,
    onSelect: () => list.onRemove(person)
  }
  const ask: PersonAction | null = teamShareResendable(person)
    ? {
        key: 'resend',
        label: t('bots.teamShare.resendInvite', 'Resend invite'),
        icon: <Mail />,
        onSelect: () => list.onResend(person)
      }
    : declined
      ? {
          key: 'share-again',
          label: t('bots.teamShare.shareAgain', 'Share again'),
          icon: <UserPlus />,
          onSelect: () => void list.onShareAgain(person)
        }
      : null
  return (
    <PersonRow
      rowKey={person.key}
      name={teamSharePersonName(person)}
      avatar={
        person.kind === 'invite' ? (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground opacity-50">
            <Mail className="size-4" />
          </span>
        ) : undefined
      }
      description={[
        teamSharePersonWaiting(person) ? teamShareWaitingStatus(person, t) : '',
        list.showsLevels ? teamSharePersonRole(person, t) : ''
      ]}
      email={email}
      onOpen={null}
      muted
      level={level}
      actions={person.fixed ? [] : [...(ask ? [ask] : []), ...(person.fromTeam ? [] : [remove])]}
    />
  )
}

type PersonAction = {
  key: string
  label: string
  icon: React.ReactNode
  onSelect: () => void
  destructive?: boolean
}

export function PersonRow({
  rowKey,
  name,
  description,
  email = '',
  avatar,
  selected = false,
  muted = false,
  fresh = false,
  onOpen,
  level = null,
  actions
}: {
  rowKey: string
  name: string
  /** The parts of the second line, in order; empty ones are left out. */
  description: readonly string[]
  /** Tells them from someone of the same name: a line of its own, cut to fit. */
  email?: string
  avatar?: React.ReactNode
  selected?: boolean
  muted?: boolean
  fresh?: boolean
  onOpen: (() => void) | null
  /** Their level to pick, above the actions. */
  level?: React.ComponentProps<typeof LevelChoices>['level'] | null
  actions: readonly PersonAction[]
}): React.JSX.Element {
  const t = useTranslate()
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const hasMenu = level !== null || actions.length > 0
  const dividedBefore = (action: PersonAction, index: number): boolean =>
    index === 0 ? level !== null : action.destructive === true
  const line = description.filter(Boolean).join(' · ')
  const row = (
    <BotConnectorPageRow
      rowKey={rowKey}
      page={null}
      onOpen={onOpen}
      openLabel={email ? nameWithEmail(name, email) : undefined}
      selected={selected || dropdownOpen || contextOpen}
      muted={muted}
      emphasized={fresh}
      icon={null}
      logo={
        avatar ?? (
          <ConnectorAvatar
            avatarUrl={null}
            name={name}
            className={cn('size-8 text-xs', muted && 'opacity-50')}
          />
        )
      }
      name={name}
      status={null}
      description={
        line || email ? (
          <>
            {line}
            {email ? <span className="block truncate">{email}</span> : null}
          </>
        ) : null
      }
      trailing={
        <>
          {fresh ? (
            <span
              role="img"
              aria-label={t('bots.people.newSinceLooked', 'New since you looked')}
              className="size-1.5 shrink-0 rounded-full bg-foreground"
            />
          ) : null}
          {hasMenu ? (
            <DropdownMenu modal={false} onOpenChange={setDropdownOpen}>
              {/* Over the stretched row button, so it opens the menu rather than the row. */}
              <span className="relative flex shrink-0 items-center">
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t('bots.teamShare.personActions', 'Actions for {{name}}', {
                      name: nameWithEmail(name, email)
                    })}
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
              </span>
              <DropdownMenuContent align="end" className={level ? 'max-w-md min-w-72' : 'w-52'}>
                {level ? <LevelChoices level={level} /> : null}
                {actions.map((action, index) => (
                  <Fragment key={action.key}>
                    {dividedBefore(action, index) ? <DropdownMenuSeparator /> : null}
                    <DropdownMenuItem
                      variant={action.destructive ? 'destructive' : 'default'}
                      onSelect={action.onSelect}
                    >
                      {action.icon}
                      {action.label}
                    </DropdownMenuItem>
                  </Fragment>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </>
      }
    >
      {null}
    </BotConnectorPageRow>
  )
  // The row's button covers the email, so the tooltip sits on the whole row.
  const titled = <div title={email || undefined}>{row}</div>
  if (!hasMenu) {
    return titled
  }
  return (
    <ContextMenu onOpenChange={setContextOpen}>
      <ContextMenuTrigger asChild>{titled}</ContextMenuTrigger>
      <ContextMenuContent className={level ? 'max-w-md min-w-72' : 'w-52'}>
        {level ? <LevelChoices level={level} menu="context" /> : null}
        {actions.map((action, index) => (
          <Fragment key={action.key}>
            {dividedBefore(action, index) ? <ContextMenuSeparator /> : null}
            <ContextMenuItem
              variant={action.destructive ? 'destructive' : 'default'}
              onSelect={action.onSelect}
            >
              {action.icon}
              {action.label}
            </ContextMenuItem>
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}
