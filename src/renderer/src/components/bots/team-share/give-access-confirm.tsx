// The Share dialog and Settings confirm the same recipients and grant.
import { KeyRound, Laptop, MessageSquare, ShieldAlert } from 'lucide-react'
import { DialogDescription } from '@/components/ui/dialog'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useScrollEdgeFades } from '@/lib/list-interaction/use-scroll-edge-fades'
import { TONE } from '../bot-access-confirm'
import type { TeamSharePerson } from './bot-team-share-people'

export function giveAccessWords(
  t: Translate,
  agent: string,
  count: number
): { title: string; confirmLabel: string } {
  return {
    title:
      count === 1
        ? t('bots.teamShare.give.titleOne', 'Give access to {{name}} on your computer?', {
            name: agent
          })
        : t(
            'bots.teamShare.give.titleMany',
            'Give {{count}} people access to {{name}} on your computer?',
            { count, name: agent }
          ),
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

export function GiveAccessFacts({
  t,
  agent,
  recipients
}: {
  t: Translate
  agent: string
  recipients: readonly TeamSharePerson[]
}): React.JSX.Element {
  const {
    ref: bodyRef,
    scrollable: bodyScrollable,
    className: bodyFades
  } = useScrollEdgeFades<HTMLDivElement>()
  const {
    ref: listRef,
    scrollable: listScrollable,
    className: listFades
  } = useScrollEdgeFades<HTMLUListElement>()
  const rows = [
    {
      Icon: Laptop,
      text: t('bots.teamShare.give.files', 'Run commands and change any of your files')
    },
    {
      Icon: KeyRound,
      text: t('bots.teamShare.give.accounts', 'Use your accounts, like GitHub and Google')
    },
    {
      Icon: MessageSquare,
      text: t('bots.teamShare.give.chats', 'Read all of {{name}}’s chats, yours too', {
        name: agent
      })
    }
  ]
  return (
    <div
      ref={bodyRef}
      tabIndex={bodyScrollable ? 0 : undefined}
      className={cn(
        'scrollbar-sleek flex min-h-24 min-w-0 flex-col overflow-y-auto wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        bodyFades
      )}
    >
      <ul
        ref={listRef}
        tabIndex={listScrollable ? 0 : undefined}
        className={cn(
          'scrollbar-sleek mb-4 max-h-32 space-y-1 overflow-y-auto rounded-lg bg-muted px-3 py-2 text-[13px] leading-5 select-text outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          recipients.length > 1 ? 'min-h-16' : 'min-h-9',
          listFades
        )}
      >
        {recipients.map((person) => (
          <li key={person.key}>
            {person.kind === 'account' && person.name !== person.email ? (
              <bdi className="block font-medium">{person.name}</bdi>
            ) : null}
            <bdi dir="ltr">{person.email}</bdi>
          </li>
        ))}
      </ul>
      <DialogDescription asChild>
        <p className="flex shrink-0 items-start gap-2">
          <ShieldAlert className={cn('mt-0.5 size-4 shrink-0', TONE.high.icon)} aria-hidden />
          <span className={cn('min-w-0 text-sm leading-5 font-medium', TONE.high.ink)}>
            {t(
              'bots.teamShare.give.warning',
              'They’ll have the same access you have on this computer.'
            )}
          </span>
        </p>
      </DialogDescription>
      <ul className="mt-2.5 flex shrink-0 flex-col gap-2 text-sm leading-5">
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
