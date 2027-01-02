// A shared agent's People tab, built like Connectors: who has access, each opening their own workspace
// here, and who was asked; your row brings your own tabs back. Unshared, it offers the Share dialog.
// A teammate sees the same people and opens their workspaces as the owner does, a Member only the list;
// asking and removing people is the owner's and the Admins'.
import { useMemo, useState } from 'react'
import { Search, Share2, Trash2 } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useNow } from '@/lib/window-activity/use-now'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { botRefKey, botTarget } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import { botAccountDisplayName, botHome, botHomeStartedAt } from '#shared/bots/chats/bot-home-of'
import { botChatPeople } from '#shared/bots/chats/bot-chat-people'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey,
  type PersonWorkspaceKey
} from '#shared/workspace/identity/person-workspace-key'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useBotOwnChatTree } from '../chat-tree/use-bot-chat-tree'
import { BotTeamShareDialogHost } from '../team-share/BotTeamShareDialogHost'
import { useBotPanelSharing } from '../team-share/use-bot-panel-sharing'
import { useBotTeamShareList, type BotTeamShareList } from '../team-share/use-bot-team-share-list'
import {
  teamSharePeople,
  teamSharePersonWaiting,
  type TeamSharePerson
} from '#shared/bots/sharing/bot-share-people'
import {
  nameWithEmail,
  shareLevelName,
  teamAccessLabel,
  teamSharePersonName
} from '../team-share/bot-team-share-people'
import { personLevel } from '../team-share/BotTeamShareLevels'
import { PersonRow, WaitingPersonRow } from './BotPersonRow'
import { offerText, useMakeOwner } from './use-make-owner'
import { BotConnectorList } from '@/components/settings/bots/BotConnectorsSection'
import {
  useCanViewOwner,
  useCanViewTeammates,
  endTeammateView,
  seesOthersWorkspaces,
  viewTeammateWorkspace
} from '@/runtime/teammate-view/teammate-view-owner'
import { useTeammateTabChanges } from '@/runtime/teammate-view/teammate-tab-changes'

/** Search shows once the list outgrows the panel's first screen. */
const SEARCH_FROM = 9

type Teammate = {
  accountId: string
  name: string
  email: string
  key: PersonWorkspaceKey
  lastActiveAt: number
}

export default function BotPeoplePanel(): React.JSX.Element | null {
  const workspaceId = useAppStoreKey('activeWorktreeId')
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId') ?? undefined
  const bot = useBotForWorkspace(workspaceId, hostId)
  const canView = useCanViewTeammates(bot)
  if (!bot || !canView) {
    return null
  }
  return bot.shareViewer ? (
    <TeammatesPeople key={botRefKey(bot)} bot={bot} viewer={bot.shareViewer} />
  ) : (
    <OwnersPeople key={botRefKey(bot)} bot={bot} />
  )
}

/** When each person's own chats were last active, by account; the owner's (no person) by
 *  OWNER_VIEW_ACCOUNT. A viewer's tabs and chats in someone's workspace are the viewer's, so they
 *  never read as that person's. A team's Member reads none, though an older host still sends them. */
function useLastActive(bot: Bot): ReadonlyMap<string, number> {
  const tree = useBotOwnChatTree(bot)
  const seesOthers = seesOthersWorkspaces(bot)
  return useMemo(() => {
    const lastActive = new Map<string, number>()
    for (const chat of seesOthers ? tree.chats : []) {
      const id = chat.person?.accountId ?? OWNER_VIEW_ACCOUNT
      lastActive.set(id, Math.max(lastActive.get(id) ?? 0, chat.lastActiveAt))
    }
    return lastActive
  }, [tree.chats, seesOthers])
}

function teammateOf(
  bot: Bot,
  person: { accountId: string; name: string },
  email: string,
  lastActive: ReadonlyMap<string, number>
): Teammate {
  return {
    ...person,
    email,
    key: personWorkspaceKey({
      folderWorkspaceId: bot.folderWorkspaceId,
      botId: bot.id,
      accountId: person.accountId
    }),
    lastActiveAt: lastActive.get(person.accountId) ?? 0
  }
}

/** The owner's People: who has access, who was asked, and the Share dialog to add or remove them. */
function OwnersPeople({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const { sharing, setSharing, sharingOffered } = useBotPanelSharing()
  const lastActive = useLastActive(bot)
  const teammates = useMemo(
    () =>
      botChatPeople(bot).flatMap((person) => {
        const share = bot.shares?.find(
          (entry) => entry.kind === 'account' && entry.accountId === person.accountId
        )
        // Only someone who accepted has tabs to open; the rest list as asked.
        return share?.kind === 'account' && share.acceptedAt !== undefined
          ? [
              {
                ...teammateOf(bot, person, share.email, lastActive),
                shareId: share.shareId,
                listed: teamSharePeople([share])[0]
              }
            ]
          : []
      }),
    [bot, lastActive]
  )
  const list = useBotTeamShareList(bot, { readsTeam: false })
  const account = useBotHostOrcaAccount(bot.hostId)
  const ownName = account?.state === 'signed-in' ? (botAccountDisplayName(account) ?? '') : ''
  return (
    <PeopleList
      bot={bot}
      teammates={teammates}
      you={{
        name: ownName || t('bots.teamShare.owner', 'Owner'),
        searchName: ownName,
        description: t('bots.people.youOwner', 'You · owner')
      }}
      manage={{
        list,
        // Asked, not in yet, or declined: the Share dialog's rows, with its actions.
        waiting: list.people.filter(teamSharePersonWaiting),
        onShare: sharingOffered ? () => setSharing('people') : null,
        dialog:
          sharing === 'people' ? (
            <BotTeamShareDialogHost bot={bot} onClose={() => setSharing(null)} />
          ) : null
      }}
    />
  )
}

/** A teammate's People: the same people by name, each workspace opening here. An Admin's host sends the
 *  share list too, so they add and remove Members; a Member's only to read. */
function TeammatesPeople({
  bot,
  viewer
}: {
  bot: Bot
  viewer: NonNullable<Bot['shareViewer']>
}): React.JSX.Element {
  const t = useTranslate()
  const lastActive = useLastActive(bot)
  const { sharing, setSharing, sharingOffered } = useBotPanelSharing()
  const list = useBotTeamShareList(bot, { readsTeam: false })
  const listed = list.showsLevels ? viewer.people : undefined
  const teammates = useMemo(() => {
    const shareOf = (accountId: string) =>
      listed?.find((share) => share.kind === 'account' && share.accountId === accountId)
    return viewer.teammates.flatMap((person) =>
      person.joined && person.accountId !== viewer.accountId
        ? [
            {
              ...teammateOf(
                bot,
                // A row its host gave neither display name nor email falls back to a plain label.
                { ...person, name: person.name || t('bots.teamShare.teammate', 'Teammate') },
                shareOf(person.accountId)?.email ?? '',
                lastActive
              ),
              shareId: shareOf(person.accountId)?.shareId
            }
          ]
        : []
    )
  }, [bot, viewer, listed, lastActive, t])
  const manages = listed !== undefined && viewer.role !== 'member'
  // As `useBotPanelSharing` closes it: made an Admin again, they don't find it open.
  if (!manages && sharing === 'people') {
    setSharing(null)
  }
  const withRows = teammates.map((person) => ({
    ...person,
    listed: list.people.find(({ key }) => key === person.shareId)
  }))
  const ownName =
    viewer.teammates.find((person) => person.accountId === viewer.accountId)?.name || undefined
  return (
    <PeopleList
      bot={bot}
      teammates={withRows}
      you={{
        name: ownName ?? t('bots.chats.filter.you', 'You'),
        searchName: ownName ?? '',
        description: t('bots.chats.filter.you', 'You')
      }}
      owner={{
        name: viewer.ownerName ?? t('bots.teamShare.owner', 'Owner'),
        lastActiveAt: lastActive.get(OWNER_VIEW_ACCOUNT) ?? 0
      }}
      manage={
        listed
          ? {
              list,
              waiting: list.people.filter(teamSharePersonWaiting),
              onShare: manages && sharingOffered ? () => setSharing('people') : null,
              dialog:
                sharing === 'people' ? (
                  <BotTeamShareDialogHost bot={bot} onClose={() => setSharing(null)} />
                ) : null
            }
          : null
      }
    />
  )
}

type PeopleManage = {
  list: BotTeamShareList
  waiting: readonly TeamSharePerson[]
  onShare: (() => void) | null
  dialog: React.JSX.Element | null
}

function PeopleList({
  bot,
  teammates,
  you,
  owner = null,
  manage
}: {
  bot: Bot
  /** `listed`: their row of the Share dialog, on the owner's list. */
  teammates: readonly (Teammate & { shareId?: string; listed?: TeamSharePerson })[]
  you: { name: string; searchName: string; description: string }
  /** On a teammate's window: the owner, whose own workspace opens as anyone's does. */
  owner?: { name: string; lastActiveAt: number } | null
  /** The share list, with what its viewer may do to it. */
  manage: PeopleManage | null
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const now = useNow(60_000)
  const lastChat = (at: number): string =>
    t('bots.people.lastChat', 'Last chat {{when}}', {
      when: formatUiRelativeTime(Math.min(0, at - now), intlLocale, now)
    })
  const [query, setQuery] = useState('')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const ownerKey = owner
    ? personWorkspaceKey({
        folderWorkspaceId: bot.folderWorkspaceId,
        botId: bot.id,
        accountId: OWNER_VIEW_ACCOUNT
      })
    : null
  const makeOwner = useMakeOwner(bot)
  const opensOthers = seesOthersWorkspaces(bot)
  const ownerOpens = useCanViewOwner(bot) && ownerKey !== null && opensOthers
  // The owner's list is watched as anyone's is, where his host lets them open it.
  const fresh = useTeammateTabChanges(
    useMemo(
      () =>
        opensOthers
          ? [...teammates.map(({ key }) => key), ...(ownerOpens && ownerKey ? [ownerKey] : [])]
          : [],
      [teammates, opensOthers, ownerOpens, ownerKey]
    ),
    botTarget(bot)
  )
  const viewed =
    ownerKey === activeWorktreeId
      ? ownerKey
      : teammates.find((person) => person.key === activeWorktreeId)?.key
  const waiting = manage?.waiting ?? []
  const everyone = manage?.list.everyone
  if (teammates.length === 0 && waiting.length === 0 && !owner) {
    return (
      <div className="@container/connectors-panel bg-sidebar px-2 py-3 text-sidebar-foreground">
        <NoPeople bot={bot} onShare={manage?.onShare ?? null} />
        {manage?.dialog}
      </div>
    )
  }
  const sameName = (name: string): string => foldSearchText(name.trim().replace(/\s+/g, ' '))
  const shownNames = [
    you.name,
    ...(owner ? [owner.name] : []),
    ...teammates.map(({ name }) => name),
    ...waiting.map(teamSharePersonName)
  ].map(sameName)
  /** Tells two people of one name apart; anyone else's is left to the Share dialog and the search. */
  const emailOfNamesake = (name: string, email: string): string =>
    sameName(name) !== sameName(email) &&
    shownNames.filter((other) => other === sameName(name)).length > 1
      ? email
      : ''
  /** Only the owner's copy says for sure who never opened the bot. */
  const activityOf = ({ accountId, lastActiveAt }: Teammate): string =>
    lastActiveAt > 0
      ? lastChat(lastActiveAt)
      : manage &&
          !owner &&
          botHome(bot, { accountId }) === null &&
          botHomeStartedAt(bot, { accountId }) === undefined
        ? t('bots.people.notOpened', 'Hasn’t opened {{name}} yet', { name: bot.name })
        : ''
  const showOwn = (): void =>
    endTeammateView(folderWorkspaceKey(bot.folderWorkspaceId), 'pick-self')
  // A hidden field filters nothing: removing someone can hide it with a query still typed.
  const searchable = teammates.length + waiting.length + (owner ? 2 : 1) >= SEARCH_FROM
  const searchWords = toSearchWords(searchable ? query : '')
  const youLabel = t('bots.chats.filter.you', 'You')
  const matches = (...names: string[]): boolean => {
    const text = foldSearchText(names.join('\n'))
    return searchWords.every((word) => includesComposedSearchText(text, word))
  }
  const shown = teammates
    .filter((person) => matches(person.name, person.email))
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
  const waitingShown = waiting.filter((person) =>
    matches(teamSharePersonName(person), person.email)
  )
  const youShown = matches(youLabel, you.searchName)
  const ownerLabel = t('bots.teamShare.owner', 'Owner')
  const ownerShown = owner !== null && matches(owner.name, ownerLabel)
  return (
    <div className="scrollbar-sleek @container/connectors-panel flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-3">
      <section className="flex flex-col gap-0.5">
        <BotConnectorList
          title={t('bots.people.tab', 'People')}
          onAdd={manage?.onShare ?? null}
          notices={
            searchable ? (
              <div className="px-1 pb-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t('bots.people.search', 'Search people')}
                    aria-label={t('bots.people.search', 'Search people')}
                    density="compact"
                    inset="leadingIcon"
                  />
                </div>
              </div>
            ) : null
          }
        >
          {youShown ? (
            <PersonRow
              rowKey="you"
              name={you.name}
              description={[you.name === you.description ? '' : you.description]}
              selected={viewed === undefined}
              onOpen={showOwn}
              actions={[]}
            />
          ) : null}
          {ownerShown ? (
            <PersonRow
              rowKey="owner"
              name={owner.name}
              description={[
                owner.name === ownerLabel ? '' : ownerLabel,
                owner.lastActiveAt > 0 ? lastChat(owner.lastActiveAt) : ''
              ]}
              selected={viewed === ownerKey}
              fresh={ownerKey !== null && fresh.has(ownerKey)}
              onOpen={
                ownerOpens
                  ? () => viewTeammateWorkspace(bot, OWNER_VIEW_ACCOUNT, 'people-row')
                  : null
              }
              actions={[]}
            />
          ) : null}
          {shown.map((person) => (
            <PersonRow
              key={person.accountId}
              rowKey={person.accountId}
              name={person.name}
              description={[
                offerText(t, bot, person.accountId) ?? activityOf(person),
                manage?.list.showsLevels && person.listed
                  ? shareLevelName(t, person.listed.level ?? 'member')
                  : teamAccessLabel(person.shareId, everyone, t)
              ]}
              email={emailOfNamesake(person.name, person.email)}
              selected={viewed === person.key}
              fresh={fresh.has(person.key)}
              onOpen={
                opensOthers
                  ? () => viewTeammateWorkspace(bot, person.accountId, 'people-row')
                  : null
              }
              level={
                manage && person.listed
                  ? personLevel(t, bot.name, person.listed, manage.list)
                  : null
              }
              actions={[
                ...(makeOwner && person.shareId
                  ? [makeOwner({ ...person, shareId: person.shareId })]
                  : []),
                // The team gives it to them, also while it can't be read: nothing to take away here.
                ...(manage && person.shareId && !person.listed?.fromTeam && !person.listed?.fixed
                  ? [
                      {
                        key: 'remove',
                        label: t('bots.people.removeAccess', 'Remove access…'),
                        icon: <Trash2 />,
                        destructive: true,
                        onSelect: () =>
                          void manage.list.removal.confirmAndRemove({
                            shareId: person.shareId!,
                            name: nameWithEmail(
                              person.name,
                              emailOfNamesake(person.name, person.email)
                            )
                          })
                      }
                    ]
                  : [])
              ]}
            />
          ))}
          {manage
            ? waitingShown.map((person) => (
                <WaitingPersonRow
                  key={person.key}
                  agent={bot.name}
                  person={person}
                  email={emailOfNamesake(teamSharePersonName(person), person.email)}
                  list={manage.list}
                />
              ))
            : null}
          {!youShown && !ownerShown && shown.length === 0 && waitingShown.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              {t('bots.people.noMatch', 'No one matches.')}
            </p>
          ) : null}
        </BotConnectorList>
        {bot.shareViewer?.role === 'member' ? (
          <p className="px-2 pt-2 text-xs leading-5 text-pretty text-muted-foreground">
            {t(
              'bots.member.ownChatsOnly',
              'You see only your own chats. To see all chats or change {{bot}}, ask {{owner}} to make you an Admin.',
              {
                bot: bot.name,
                owner: bot.shareViewer.ownerName ?? t('bots.member.itsOwner', 'its owner')
              }
            )}
          </p>
        ) : null}
      </section>
      {manage?.dialog}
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
