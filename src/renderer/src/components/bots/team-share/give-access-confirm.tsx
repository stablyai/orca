// What Give access says before anyone is shared with: one title, warning and three rows, drawn in
// place by the Share dialog and in the app's confirm by Settings › Sharing.
import { KeyRound, Laptop, MessageSquare, ShieldAlert } from 'lucide-react'
import { DialogDescription } from '@/components/ui/dialog'
import type { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { TONE } from '../bot-access-confirm'

type Translate = ReturnType<typeof useTranslate>

/** Names under a many-person title: two at most, then how many more. */
export function teamShareNamesLine(t: Translate, names: readonly string[]): string {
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
  names: readonly string[]
): { title: string; subtitle: string | undefined; confirmLabel: string } {
  return {
    title:
      names.length === 1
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
export function GiveAccessFacts({ t, agent }: { t: Translate; agent: string }): React.JSX.Element {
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
    <div className="min-w-0">
      <DialogDescription asChild>
        <p className="flex items-center gap-2">
          <ShieldAlert className={cn('size-4 shrink-0', TONE.high.icon)} aria-hidden />
          <span className={cn('min-w-0 text-sm leading-5 font-medium', TONE.high.ink)}>
            {t(
              'bots.teamShare.give.warning',
              'They’ll have the same access you have on this computer.'
            )}
          </span>
        </p>
      </DialogDescription>
      <ul className="mt-2.5 flex flex-col gap-2 text-sm leading-5">
        {rows.map(({ Icon, text }) => (
          <li key={text} className="flex min-w-0 items-center gap-2.5">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 truncate" title={text}>
              {text}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
