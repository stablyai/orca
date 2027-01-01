// A person on an agent's People tab, drawn on the connector row: the same actions on right-click and ⋯.
import { Fragment, useState } from 'react'
import { Check, Ellipsis, Mail, Trash2, UserPlus } from 'lucide-react'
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
import { BOT_SHARE_LEVELS } from '#shared/bots/sharing/bot-share-role'
import type { BotTeamShareList } from '../team-share/use-bot-team-share-list'
import {
  nameWithEmail,
  shareLevelName,
  teamSharePersonName,
  teamShareResendable,
  teamShareWaitingStatus,
  type TeamSharePerson
} from '../team-share/bot-team-share-people'
import { BotConnectorPageRow } from '../connectors/BotConnectorPageRow'

export function WaitingPersonRow({
  person,
  email,
  list
}: {
  person: TeamSharePerson
  email: string
  list: BotTeamShareList
}): React.JSX.Element {
  const t = useTranslate()
  const declined = person.kind === 'account' && person.answer === 'declined'
  const levels = declined ? [] : levelActions(t, person, list)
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
        teamShareWaitingStatus(person, t),
        levels.length > 0 ? shareLevelName(t, person.level ?? 'member') : ''
      ]}
      email={email}
      onOpen={null}
      muted
      actions={[...levels, ...(ask ? [ask] : []), ...(person.fromTeam ? [] : [remove])]}
    />
  )
}

/** Member and Admin with a check on theirs; none while the agent's computer knows no levels. */
export function levelActions(
  t: ReturnType<typeof useTranslate>,
  person: TeamSharePerson,
  { onSetLevel }: Pick<BotTeamShareList, 'onSetLevel'>
): PersonAction[] {
  return onSetLevel
    ? BOT_SHARE_LEVELS.map((level) => {
        const theirs = (person.level ?? 'member') === level
        return {
          key: level,
          label: shareLevelName(t, level),
          icon: theirs ? <Check /> : <span className="size-3.5" />,
          onSelect: () => (theirs && !person.fromTeam ? undefined : void onSetLevel(person, level))
        }
      })
    : []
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
  actions: readonly PersonAction[]
}): React.JSX.Element {
  const t = useTranslate()
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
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
          {actions.length > 0 ? (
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
              <DropdownMenuContent align="end" className="w-52">
                {actions.map((action) => (
                  <Fragment key={action.key}>
                    {action.destructive && actions.length > 1 ? <DropdownMenuSeparator /> : null}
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
  if (actions.length === 0) {
    return titled
  }
  return (
    <ContextMenu onOpenChange={setContextOpen}>
      <ContextMenuTrigger asChild>{titled}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        {actions.map((action) => (
          <Fragment key={action.key}>
            {action.destructive && actions.length > 1 ? <ContextMenuSeparator /> : null}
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
