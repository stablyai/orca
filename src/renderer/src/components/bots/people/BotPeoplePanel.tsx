// A shared agent's People tab, built like Connectors: who has access, each opening their own workspace
// here, and who was asked; your row brings your own tabs back. Unshared, it offers the Share dialog.
import { useMemo, useState } from 'react'
import { ArrowRight, Search, Share2, Trash2 } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import type { Bot } from '../../../../../shared/bot-types'
import { botChatPeople } from '../../../../../shared/bots/bot-chat-people'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  personWorkspaceKey,
  type PersonWorkspaceKey
} from '../../../../../shared/workspace/identity/person-workspace-key'
import { useBotForWorkspace } from '../bot-workspace'
import { useBotOwnChatTree } from '../use-bot-chat-tree'
import { BotTeamShareDialogHost } from '../team-share/BotTeamShareDialogHost'
import { useBotPanelSharing } from '../team-share/use-bot-panel-sharing'
import { useBotTeamShareList } from '../team-share/use-bot-team-share-list'
import { teamSharePersonName, teamSharePersonWaiting } from '../team-share/bot-team-share-people'
import { PersonRow, WaitingPersonRow } from './BotPersonRow'
import { BotConnectorList } from '@/components/settings/bots/BotConnectorsSection'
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
  email: string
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
      // Only someone who accepted has tabs to open; the rest list as asked.
      return share?.kind === 'account' && share.acceptedAt !== undefined
        ? [
            {
              ...person,
              shareId: share.shareId,
              email: share.email,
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
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const viewed = teammates.find((person) => person.key === activeWorktreeId)?.key
  const list = useBotTeamShareList(bot)
  const account = useBotHostOrcaAccount(bot.hostId)
  const ownName =
    (account?.state === 'signed-in' ? (account.displayName ?? account.email) : null) ?? ''
  const shareDialog =
    sharing === 'people' ? (
      <BotTeamShareDialogHost bot={bot} onClose={() => setSharing(null)} />
    ) : null
  // Asked, not in yet, or declined: the Share dialog's rows, with its actions.
  const waiting = list.people.filter(teamSharePersonWaiting)
  if (teammates.length === 0 && waiting.length === 0) {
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
  const searchable = teammates.length + waiting.length + 1 >= SEARCH_FROM
  const needle = searchable ? query.trim().toLowerCase() : ''
  const youLabel = t('bots.chats.filter.you', 'You')
  const matches = (...names: string[]): boolean =>
    !needle || names.some((name) => name.toLowerCase().includes(needle))
  // Their last tab change, as their host stamps it; an older host's lists show their last chat.
  const changedAt = (person: Teammate): number =>
    changes.changedAt.get(person.key) ?? person.lastActiveAt
  const shown = teammates
    .filter((person) => matches(person.name, person.email))
    .sort((a, b) => changedAt(b) - changedAt(a))
  const waitingShown = waiting.filter((person) =>
    matches(teamSharePersonName(person), person.email)
  )
  const youShown = matches(youLabel, ownName)
  const viewTabs = t('bots.people.viewTabs', 'View tabs')
  return (
    <div className="scrollbar-sleek @container/connectors-panel flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-3">
      <section className="flex flex-col gap-0.5">
        <BotConnectorList
          title={t('bots.people.tab', 'People')}
          onAdd={sharingOffered ? () => setSharing('people') : null}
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
              name={ownName || t('bots.teamShare.owner', 'Owner')}
              description={t('bots.people.youOwner', 'You · owner')}
              selected={viewed === undefined}
              onOpen={showOwn}
              actions={[]}
            />
          ) : null}
          {shown.map((person) => (
            <PersonRow
              key={person.accountId}
              rowKey={person.accountId}
              name={person.name}
              description={person.name === person.email ? null : person.email}
              selected={viewed === person.key}
              fresh={changes.fresh.has(person.key)}
              changedAt={changedAt(person)}
              onOpen={() => viewTeammateWorkspace(bot, person.accountId, 'people-row')}
              actions={[
                {
                  key: 'view',
                  label: viewTabs,
                  icon: <ArrowRight />,
                  onSelect: () => viewTeammateWorkspace(bot, person.accountId, 'row-menu')
                },
                {
                  key: 'remove',
                  label: t('bots.people.removeAccess', 'Remove access…'),
                  icon: <Trash2 />,
                  destructive: true,
                  onSelect: () =>
                    void list.removal.confirmAndRemove({
                      shareId: person.shareId,
                      name: person.name
                    })
                }
              ]}
            />
          ))}
          {waitingShown.map((person) => (
            <WaitingPersonRow key={person.key} person={person} list={list} />
          ))}
          {!youShown && shown.length === 0 && waitingShown.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              {t('bots.people.noMatch', 'No one matches.')}
            </p>
          ) : null}
        </BotConnectorList>
      </section>
      {shareDialog}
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
