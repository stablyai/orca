// A person on an agent's People tab, drawn on the connector row: the same actions on right-click and ⋯.
import { Fragment, useState } from 'react'
import { Ellipsis, Mail, Trash2, UserPlus } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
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
import { isTeamShareId } from '#shared/bots/sharing/bot-share-role'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import type { BotTeamShareList } from '../team-share/use-bot-team-share-list'
import { teamSharePersonName, type TeamSharePerson } from '../team-share/bot-team-share-people'
import { BotConnectorPageRow } from '../connectors/BotConnectorPageRow'
import type { BotConnectorStatus } from '../connectors/bot-connector-row-parts'

export function WaitingPersonRow({
  person,
  list
}: {
  person: TeamSharePerson
  list: BotTeamShareList
}): React.JSX.Element {
  const t = useTranslate()
  const declined = person.kind === 'account' && person.answer === 'declined'
  const remove: PersonAction = {
    key: 'remove',
    label: t('bots.teamShare.remove', 'Remove'),
    icon: <Trash2 />,
    destructive: true,
    onSelect: () => list.onRemove(person)
  }
  const ask: PersonAction | null =
    person.kind === 'invite'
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
      status={
        declined
          ? { label: t('bots.teamShare.declined', 'Declined'), tone: 'warning' }
          : { label: t('bots.teamShare.invited', 'Invited'), tone: 'neutral' }
      }
      onOpen={null}
      muted
      actions={[...(ask ? [ask] : []), ...(isTeamShareId(person.key) ? [] : [remove])]}
    />
  )
}

export type PersonAction = {
  key: string
  label: string
  icon: React.ReactNode
  onSelect: () => void
  destructive?: boolean
}

export function PersonRow({
  rowKey,
  name,
  description = null,
  status = null,
  avatar,
  selected = false,
  muted = false,
  fresh = false,
  changedAt = 0,
  onOpen,
  actions
}: {
  rowKey: string
  name: string
  description?: string | null
  status?: BotConnectorStatus | null
  avatar?: React.ReactNode
  selected?: boolean
  muted?: boolean
  fresh?: boolean
  changedAt?: number
  onOpen: (() => void) | null
  actions: readonly PersonAction[]
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const row = (
    <BotConnectorPageRow
      rowKey={rowKey}
      page={null}
      onOpen={onOpen}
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
      description={description}
      status={status}
      trailing={
        <>
          {fresh ? (
            <span
              role="img"
              aria-label={t('bots.people.newSinceLooked', 'New since you looked')}
              className="size-1.5 shrink-0 rounded-full bg-foreground"
            />
          ) : null}
          {changedAt > 0 ? (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatUiShortTimeAgo(changedAt, intlLocale)}
            </span>
          ) : null}
          {actions.length > 0 ? (
            <DropdownMenu modal={false} onOpenChange={setDropdownOpen}>
              {/* Over the stretched row button, so it opens the menu rather than the row. */}
              <span className="relative shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100">
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('bots.teamShare.personActions', 'Actions for {{name}}', {
                      name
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
  if (actions.length === 0) {
    return row
  }
  return (
    <ContextMenu onOpenChange={setContextOpen}>
      <ContextMenuTrigger asChild>
        <div>{row}</div>
      </ContextMenuTrigger>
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
