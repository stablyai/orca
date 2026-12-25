// The person pick both Chats' and Items' filters open with: everyone, the viewer's own, or another person's.
import { useTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { Check, Users } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import type { Bot } from '../../../../../shared/bot-types'
import { botAccountDisplayName } from '../../../../../shared/bots/chats/bot-home-of'
import {
  botPeoplePicker,
  sameBotPersonPick,
  type BotChatPersonPick
} from '../../../../../shared/bots/chats/bot-chat-people'
import { BotOwnerAvatar } from '../connectors/bot-connector-people'

/** One person the pick offers, labelled; the viewer leads. */
export type BotPersonPickLabelled = {
  pick: BotChatPersonPick
  label: string
  /** Set only when another person here has the same name. */
  email?: string
}

/** What the pick shows by name; null for everyone. */
export function botPersonPickName(
  pick: BotChatPersonPick,
  entries: readonly BotPersonPickLabelled[]
): string | null {
  return pick.kind === 'everyone'
    ? null
    : (entries.find((entry) => sameBotPersonPick(entry.pick, pick))?.label ?? null)
}

/** The Chats and Items filters' people as their viewer sees them, labelled: "<name> (you)" first. Null for an
 *  agent shared with no one. People of one name carry their email, on the owner's own copy: a teammate's has
 *  none, as only the owner sees emails. From the agent's own people, so it is known as soon as the agent is. */
export function useBotPeoplePick(bot: Bot): BotPersonPickLabelled[] | null {
  const t = useTranslate()
  const offered = useTeamSharingOffered()
  const entries = offered ? botPeoplePicker(bot, null) : null
  // Only the owner's own shared copy names its viewer by the host's sign-in.
  const account = useBotHostOrcaAccount(bot.hostId, entries !== null && !bot.shareViewer)
  if (!entries) {
    return null
  }
  const owner = !bot.shareViewer && account?.state === 'signed-in' ? account : null
  const shares = bot.shareViewer ? undefined : bot.shares
  const people = entries.map(({ pick, name }) => {
    const email =
      pick.kind === 'person'
        ? shares?.find(
            (share) => share.kind === 'account' && share.accountId === pick.person.accountId
          )?.email
        : owner?.email
    return { pick, name: name ?? botAccountDisplayName(owner), email: email?.trim() }
  })
  const sameName = (name: string) => people.filter((person) => person.name === name).length > 1
  return people.map(({ pick, name, email }, index) => ({
    pick,
    label:
      index === 0
        ? name
          ? t('bots.teamShare.you', '{{name}} (you)', { name })
          : t('bots.chats.filter.you', 'You')
        : (name ??
          (pick.kind === 'owner'
            ? t('bots.items.filter.owner', 'Owner')
            : t('bots.teamShare.teammate', 'Teammate'))),
    ...(name && email && email !== name && sameName(name) ? { email } : {})
  }))
}

function PickItem({
  checked,
  lead,
  label,
  email,
  onSelect
}: {
  checked: boolean
  lead: React.ReactNode
  label: string
  email?: string
  onSelect: () => void
}): React.JSX.Element {
  return (
    <DropdownMenuItem onSelect={onSelect}>
      {lead}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {email ? (
          <span className="block max-w-44 truncate text-xs text-muted-foreground" title={email}>
            {email}
          </span>
        ) : null}
      </span>
      {checked ? <Check className="ml-auto" /> : <span className="size-4 shrink-0" />}
    </DropdownMenuItem>
  )
}

const personLead = (
  <span className="size-4 shrink-0">
    <BotOwnerAvatar iconClassName="size-2.5" />
  </span>
)

export function BotPersonPickItems({
  entries,
  pick,
  onPick
}: {
  /** The viewer first, then everyone else. */
  entries: readonly BotPersonPickLabelled[]
  pick: BotChatPersonPick
  onPick: (pick: BotChatPersonPick) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <PickItem
        checked={pick.kind === 'everyone'}
        lead={<Users />}
        label={t('bots.chats.filter.everyone', 'Everyone')}
        onSelect={() => onPick({ kind: 'everyone' })}
      />
      <DropdownMenuSeparator />
      <div className="scrollbar-sleek max-h-[15rem] overflow-y-auto">
        {entries.map((entry) => (
          <PickItem
            key={entry.pick.kind === 'person' ? entry.pick.person.accountId : entry.pick.kind}
            checked={sameBotPersonPick(entry.pick, pick)}
            lead={personLead}
            label={entry.label}
            email={entry.email}
            onSelect={() => onPick(entry.pick)}
          />
        ))}
      </div>
    </>
  )
}
