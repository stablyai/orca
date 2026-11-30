// A shared agent's People tab: who has access, each opening their own workspace here; your row
// brings your own tabs back. Unshared, it offers the Share dialog.
import { useMemo, useState } from 'react'
import { ArrowRight, Search, Share2, Trash2, UserPlus } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { ConnectorAvatar } from '@/components/ConnectorAvatar'
import { cn } from '@/lib/class-names'
import { formatShortTimeAgo } from '@/lib/time-format/short-time-ago'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import type { Bot } from '../../../../../shared/bot-types'
import { botChatPeople } from '../../../../../shared/bots/bot-chat-people'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  personWorkspaceKey,
  type PersonWorkspaceKey
} from '../../../../../shared/workspace/identity/person-workspace-key'
import { useBotForWorkspace } from '../bot-workspace'
import { useBotOwnChatTree } from '../use-bot-chat-tree'
import { BotTeamShareDialogHost } from '../team-share/BotTeamShareDialogHost'
import { useBotPanelSharing } from '../team-share/use-bot-panel-sharing'
import { useRemoveTeammateAccess } from '../team-share/use-remove-teammate-access'
import {
  useCanViewTeammates,
  endTeammateView,
  viewTeammateWorkspace
} from '@/runtime/teammate-view/teammate-view-owner'
import { useTeammateTabChanges } from '@/runtime/teammate-view/teammate-tab-changes'

/** Search shows once the list outgrows the panel's first screen. */
const SEARCH_FROM = 9

type Teammate = {
  accountId: string
  shareId: string
  name: string
  key: PersonWorkspaceKey
  lastActiveAt: number
}

export default function BotPeoplePanel(): React.JSX.Element | null {
  const workspaceId = useAppStore((s) => s.activeWorktreeId)
  const bot = useBotForWorkspace(workspaceId)
  const canView = useCanViewTeammates(bot)
  return bot && canView ? <BotPeople key={bot.id} bot={bot} /> : null
}

function useTeammates(bot: Bot): Teammate[] {
  const tree = useBotOwnChatTree(bot)
  return useMemo(() => {
    const lastActive = new Map<string, number>()
    for (const chat of tree.chats) {
      const id = chat.person?.accountId
      if (id) {
        lastActive.set(id, Math.max(lastActive.get(id) ?? 0, chat.lastActiveAt))
      }
    }
    return botChatPeople(bot).flatMap((person) => {
      const share = bot.shares?.find(
        (entry) => entry.kind === 'account' && entry.accountId === person.accountId
      )
      return share
        ? [
            {
              ...person,
              shareId: share.shareId,
              key: personWorkspaceKey({
                folderWorkspaceId: bot.folderWorkspaceId,
                botId: bot.id,
                accountId: person.accountId
              }),
              lastActiveAt: lastActive.get(person.accountId) ?? 0
            }
          ]
        : []
    })
  }, [bot, tree.chats])
}

function BotPeople({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const { sharing, setSharing, sharingOffered } = useBotPanelSharing()
  const [query, setQuery] = useState('')
  const teammates = useTeammates(bot)
  const changes = useTeammateTabChanges(useMemo(() => teammates.map(({ key }) => key), [teammates]))
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const viewed = useAppStore((s) =>
    s.activeWorktreeId &&
    isPersonWorkspaceKey(s.activeWorktreeId) &&
    homeOfPersonWorkspace(s.activeWorktreeId) === home
      ? s.activeWorktreeId
      : undefined
  )
  const account = useBotHostOrcaAccount(bot.hostId)
  const ownName =
    (account?.state === 'signed-in' ? (account.displayName ?? account.email) : null) ?? ''
  const removeAccess = useRemoveTeammateAccess(bot)
  const shareDialog =
    sharing === 'people' ? (
      <BotTeamShareDialogHost bot={bot} onClose={() => setSharing(null)} />
    ) : null
  if (teammates.length === 0) {
    return (
      <div className="@container/connectors-panel bg-sidebar px-2 py-3 text-sidebar-foreground">
        <NoPeople bot={bot} onShare={sharingOffered ? () => setSharing('people') : null} />
        {shareDialog}
      </div>
    )
  }
  const showOwn = (): void =>
    endTeammateView(folderWorkspaceKey(bot.folderWorkspaceId), 'pick-self')
  // A hidden field filters nothing: removing someone can hide it with a query still typed.
  const searchable = teammates.length + 1 >= SEARCH_FROM
  const needle = searchable ? query.trim().toLowerCase() : ''
  const youLabel = t('bots.chats.filter.you', 'You')
  const matches = (name: string): boolean => !needle || name.toLowerCase().includes(needle)
  // Their last tab change, as their host stamps it; an older host's lists show their last chat.
  const changedAt = (person: Teammate): number =>
    changes.changedAt.get(person.key) ?? person.lastActiveAt
  const shown = teammates
    .filter((person) => matches(person.name))
    .sort((a, b) => changedAt(b) - changedAt(a))
  const youShown = matches(`${youLabel} ${ownName}`)
  return (
    <div className="flex min-h-0 flex-1 flex-col px-2 pt-2">
      <div className="flex h-7 items-center pr-0.5 pb-1 pl-2">
        <h3 className="m-0 min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
          {t('bots.people.heading', 'People with access')}
        </h3>
        {sharingOffered ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t('bots.people.share', 'Share with teammates')}
                onClick={() => setSharing('people')}
              >
                <UserPlus className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('bots.people.share', 'Share with teammates')}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {searchable ? (
        <div className="relative px-0.5 pb-2">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('bots.people.search', 'Search people')}
            aria-label={t('bots.people.search', 'Search people')}
            density="compact"
            inset="leadingIcon"
          />
        </div>
      ) : null}
      <div className="scrollbar-sleek -mx-2 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {youShown ? (
          <PersonRow
            name={youLabel}
            avatarName={ownName || youLabel}
            selected={viewed === undefined}
            actionLabel={t('bots.people.yourTabs', 'Your tabs')}
            onOpen={showOwn}
          />
        ) : null}
        {shown.map((person) => (
          <ContextMenu key={person.accountId}>
            <ContextMenuTrigger asChild>
              <PersonRow
                name={person.name}
                avatarName={person.name}
                selected={viewed === person.key}
                fresh={changes.fresh.has(person.key)}
                changedAt={changedAt(person)}
                actionLabel={t('bots.people.viewTabs', 'View tabs')}
                onOpen={() => viewTeammateWorkspace(bot, person.accountId, 'people-row')}
              />
            </ContextMenuTrigger>
            <ContextMenuContent className="w-52">
              <ContextMenuItem
                onSelect={() => viewTeammateWorkspace(bot, person.accountId, 'row-menu')}
              >
                <ArrowRight />
                {t('bots.people.viewTabs', 'View tabs')}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem
                variant="destructive"
                onSelect={() => void removeAccess({ shareId: person.shareId, name: person.name })}
              >
                <Trash2 />
                {t('bots.people.removeAccess', 'Remove access…')}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        ))}
        {!youShown && shown.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            {t('bots.people.noMatch', 'No one matches.')}
          </p>
        ) : null}
      </div>
      {shareDialog}
    </div>
  )
}

function PersonRow({
  name,
  avatarName,
  selected,
  fresh = false,
  changedAt = 0,
  actionLabel,
  onOpen,
  ...trigger
}: {
  name: string
  avatarName: string
  selected: boolean
  fresh?: boolean
  changedAt?: number
  actionLabel: string
  onOpen: () => void
} & React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      {...trigger}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen()
        }
      }}
      className={cn(
        'group/person relative flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-accent',
        selected && 'bg-accent'
      )}
    >
      <ConnectorAvatar avatarUrl={null} name={avatarName} className="size-5" />
      <span
        className={cn(
          'min-w-0 truncate text-[13px] text-foreground',
          fresh ? 'font-semibold' : 'font-medium'
        )}
      >
        {name}
      </span>
      <span className="flex-1" />
      {fresh ? (
        <span
          role="img"
          aria-label={t('bots.people.newSinceLooked', 'New since you looked')}
          className="size-1.5 shrink-0 rounded-full bg-foreground"
        />
      ) : null}
      {/* The button takes the time's place on hover, flush to the same edge, so nothing moves. */}
      <span className="relative flex h-6 min-w-6 shrink-0 items-center justify-end">
        {changedAt > 0 ? (
          <span className="text-2xs text-muted-foreground tabular-nums group-hover/person:invisible group-focus-within/person:invisible">
            {formatShortTimeAgo(changedAt)}
          </span>
        ) : null}
        <span className="absolute top-1/2 right-[-4px] -translate-y-1/2 opacity-0 group-hover/person:opacity-100 group-focus-within/person:opacity-100">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost-on-accent"
                size="icon-xs"
                aria-label={actionLabel}
                onClick={(event) => {
                  event.stopPropagation()
                  onOpen()
                }}
              >
                <ArrowRight className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{actionLabel}</TooltipContent>
          </Tooltip>
        </span>
      </span>
    </div>
  )
}

/** Built like the Connectors tab's empty state: marks, one line, one button. */
function NoPeople({ bot, onShare }: { bot: Bot; onShare: (() => void) | null }): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="flex flex-col gap-0.5">
      <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
        <div aria-hidden className="flex -space-x-2">
          {['PS', 'BC', 'AR'].map((initials) => (
            <span
              key={initials}
              className="relative flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground ring-2 ring-sidebar"
            >
              {initials}
            </span>
          ))}
        </div>
        <p className="max-w-64 text-xs leading-5 text-muted-foreground">
          {t(
            'bots.people.emptyNote',
            'Teammates get their own workspace with {{name}}, running on your computer. Their work stays visible to you.',
            { name: bot.name }
          )}
        </p>
        {onShare ? (
          <Button size="sm" onClick={onShare}>
            <Share2 />
            {t('bots.people.shareButton', 'Share')}
          </Button>
        ) : null}
      </div>
    </section>
  )
}
