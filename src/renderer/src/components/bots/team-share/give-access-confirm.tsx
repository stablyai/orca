// What Give access says before anyone is shared with: one title, warning and three rows, drawn in
// place by the Share dialog and in the app's confirm by Settings › Sharing.
import { KeyRound, Laptop, MessageSquare, ShieldAlert } from 'lucide-react'
import { DialogDescription } from '@/components/ui/dialog'
import type { useTranslate } from '@/i18n/use-translate'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import type { BotShareLevel } from '#shared/bots/sharing/bot-share-role'
import { cn } from '@/lib/class-names'
import { TONE } from '../access/bot-access-confirm'

type Translate = ReturnType<typeof useTranslate>

/** One ask before access is given: to people who get the agent, or to one who becomes an Admin. */
export type GiveAccessAsk = {
  names: readonly string[]
  /** What they get; unset, all of it, as before levels. */
  level?: BotShareLevel
  /** An Admin gives it, so its files and accounts are the owner's, by this name. */
  owner?: string
  /** They have the agent already. */
  makesAdmin?: true
}

/** Names under a many-person title: two at most, then how many more. */
function teamShareNamesLine(t: Translate, names: readonly string[]): string {
  if (names.length <= 2) {
    return names.join(t('bots.teamShare.namesAnd', ' and '))
  }
  const count = names.length - 2
  return count === 1
    ? t('bots.teamShare.namesAndOneOther', '{{first}}, {{second}} and 1 other', {
        first: names[0],
        second: names[1]
      })
    : t('bots.teamShare.namesAndOthers', '{{first}}, {{second}} and {{count}} others', {
        first: names[0],
        second: names[1],
        count
      })
}

export function giveAccessWords(
  t: Translate,
  agent: string,
  { names, makesAdmin, owner }: GiveAccessAsk
): { title: string; subtitle: string | undefined; confirmLabel: string } {
  if (makesAdmin) {
    return {
      title: t('bots.teamShare.give.titleAdmin', 'Make {{person}} an Admin of {{name}}?', {
        person: names[0],
        name: agent
      }),
      subtitle: undefined,
      confirmLabel: t('bots.teamShare.give.confirmAdmin', 'Make Admin')
    }
  }
  return {
    title: owner
      ? names.length === 1
        ? t('bots.teamShare.give.titleOneOf', 'Give {{person}} access to {{name}}?', {
            person: names[0],
            name: agent
          })
        : t('bots.teamShare.give.titleManyOf', 'Give {{count}} people access to {{name}}?', {
            count: names.length,
            name: agent
          })
      : names.length === 1
        ? t(
            'bots.teamShare.give.titleOne',
            'Give {{person}} access to {{name}} on your computer?',
            { person: names[0], name: agent }
          )
        : t(
            'bots.teamShare.give.titleMany',
            'Give {{count}} people access to {{name}} on your computer?',
            { count: names.length, name: agent }
          ),
    subtitle: names.length > 1 ? teamShareNamesLine(t, names) : undefined,
    confirmLabel: t('bots.teamShare.give.confirm', 'Give access')
  }
}

export function GiveAccessTile(): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn('grid size-9 shrink-0 place-items-center rounded-[9px]', TONE.high.tile)}
    >
      <ShieldAlert className="size-5" />
    </span>
  )
}

/** The red warning line, then what they reach, one line each. */
export function GiveAccessFacts({
  t,
  agent,
  level,
  owner
}: {
  t: Translate
  agent: string
  level: BotShareLevel | undefined
  owner?: string
}): React.JSX.Element {
  const member = level === 'member'
  const rows = [
    {
      Icon: Laptop,
      text: owner
        ? t(
            'bots.teamShare.give.memberFilesOf',
            'Ask {{name}}, which can run commands and change {{owner}}’s files',
            { name: agent, owner }
          )
        : member
          ? t(
              'bots.teamShare.give.memberFiles',
              'Ask {{name}}, which can run commands and change your files',
              { name: agent }
            )
          : t('bots.teamShare.give.files', 'Run commands and change any of your files')
    },
    {
      Icon: KeyRound,
      text: owner
        ? t(
            'bots.teamShare.give.memberAccountsOf',
            'Get answers made with {{owner}}’s accounts, like GitHub and Google',
            { owner }
          )
        : member
          ? t(
              'bots.teamShare.give.memberAccounts',
              'Get answers made with your accounts, like GitHub and Google'
            )
          : t('bots.teamShare.give.accounts', 'Use your accounts, like GitHub and Google')
    },
    {
      Icon: MessageSquare,
      text: member
        ? isBotChatSharingReleased()
          ? t(
              'bots.teamShare.give.memberChatsShared',
              'See their own chats, and chats shared with them'
            )
          : t('bots.teamShare.give.memberChats', 'See only their own chats')
        : t('bots.teamShare.give.chats', 'Read all of {{name}}’s chats, yours too', {
            name: agent
          })
    }
  ]
  return (
    <div className="min-w-0">
      <DialogDescription asChild>
        <p className="flex shrink-0 items-start gap-2">
          <ShieldAlert className={cn('mt-0.5 size-4 shrink-0', TONE.high.icon)} aria-hidden />
          <span className={cn('min-w-0 text-sm leading-5 font-medium', TONE.high.ink)}>
            {owner
              ? t(
                  'bots.teamShare.give.memberWarningOf',
                  'They’ll use {{name}} as a Member. Share only with people you trust with {{owner}}’s computer.',
                  { name: agent, owner }
                )
              : member
                ? t(
                    'bots.teamShare.give.memberWarning',
                    'They’ll use {{name}} as a Member. Share only with people you trust with this computer.',
                    { name: agent }
                  )
                : t(
                    'bots.teamShare.give.warning',
                    'They’ll have the same access you have on this computer.'
                  )}
          </span>
        </p>
      </DialogDescription>
      <ul className="mt-2.5 flex flex-col gap-2 text-sm leading-5">
        {rows.map(({ Icon, text }) => (
          <li key={text} className="flex min-w-0 items-start gap-2">
            <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 wrap-anywhere">{text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
