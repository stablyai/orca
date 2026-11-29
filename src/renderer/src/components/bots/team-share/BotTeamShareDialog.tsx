// Share an agent with people: a shortcut to the same people list Settings › Sharing draws. The caller
// owns the people, the picks and the search (useBotTeamShareList); this draws them. Share and a
// person's remove confirm in place: the same box swaps its content, its top edge held still.
import { useRef, useState } from 'react'
import { KeyRound, Laptop, MessageSquare, ShieldAlert } from 'lucide-react'
import { ConfirmationDontAskAgain } from '@/components/dismiss/confirmation/confirmation-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import { TONE } from '../bot-access-confirm'
import { BotAvatar } from '../BotAvatar'
import { teamSharePersonName, type TeamSharePerson } from './bot-team-share-people'
import { TeamShareAddField } from './BotTeamShareAddField'
import { TeamSharePeopleList } from './BotTeamShareRows'
import { stagedName } from './BotTeamShareStagedChip'
import type { BotTeamShareList } from './use-bot-team-share-list'
import type { RemovableTeammate } from './use-remove-teammate-access'

type Step = { kind: 'form' } | { kind: 'give' } | { kind: 'remove'; person: RemovableTeammate }

/** Names under a many-person title: two at most, then how many more. */
export function teamShareNamesLine(
  t: ReturnType<typeof useTranslate>,
  names: readonly string[]
): string {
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

export function BotTeamShareDialog({
  bot,
  hostName,
  onClose,
  onShared,
  sharing = false,
  othersListed,
  removal,
  ...list
}: Omit<BotTeamShareList, 'sharing'> & {
  bot: Bot
  /** The computer the agent runs on, named in the footer warning. */
  hostName: string
  sharing?: boolean
  /** Closes now; `onClose` itself may ask about picks not shared yet. */
  onClose: () => void
  /** Closes after Give access, with nothing left to ask about. */
  onShared: () => void
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [step, setStep] = useState<Step>({ kind: 'form' })
  // Where the box's top edge was when it first left the form; it stays there from then on.
  const [pinnedTop, setPinnedTop] = useState<number | null>(null)
  const go = (next: Step): void => {
    const top = contentRef.current?.getBoundingClientRect().top
    if (pinnedTop === null && top !== undefined) {
      setPinnedTop(top)
    }
    setStep(next)
    if (next.kind === 'form') {
      // The field is drawn afresh; focus goes back to it, as on open.
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }
  const onRemove = (person: TeamSharePerson): void => {
    const removable = { shareId: person.key, name: teamSharePersonName(person) }
    if (removal.asks()) {
      go({ kind: 'remove', person: removable })
    } else {
      void removal.remove(removable)
    }
  }
  const giveAccess = async (): Promise<void> => {
    if (await list.onShare()) {
      onShared()
    } else {
      go({ kind: 'form' })
    }
  }
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        ref={contentRef}
        size="flush"
        surface="security"
        className="max-h-[calc(100dvh-2rem)] grid-rows-[minmax(0,1fr)] sm:max-w-[520px]"
        style={pinnedTop === null ? undefined : { top: pinnedTop, translate: '-50% 0' }}
        aria-describedby={undefined}
        // The field, not a chip's ✕, takes focus on open.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          inputRef.current?.focus()
        }}
      >
        <div
          key={step.kind}
          className={cn(
            'grid min-h-0',
            step.kind === 'form' && 'grid-rows-[auto_auto_minmax(0,1fr)_auto]',
            // Only a step change fades; the box's own open animation covers the first form.
            pinnedTop !== null && 'animate-in fade-in-0 duration-200'
          )}
        >
          {step.kind === 'form' ? (
            <ShareForm
              bot={bot}
              hostName={hostName}
              othersListed={othersListed}
              sharing={sharing}
              inputRef={inputRef}
              list={{ ...list, onRemove }}
              onDone={onClose}
              onShare={() => go({ kind: 'give' })}
            />
          ) : step.kind === 'give' ? (
            <GiveAccessStep
              bot={bot}
              names={list.staged.map(stagedName)}
              sharing={sharing}
              onBack={() => go({ kind: 'form' })}
              onGive={() => void giveAccess()}
            />
          ) : (
            <RemoveAccessStep
              copy={removal.copy(step.person)}
              onBack={() => go({ kind: 'form' })}
              onRemove={(dontAskAgain) => {
                go({ kind: 'form' })
                void removal.remove(step.person, dontAskAgain)
              }}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ShareForm({
  bot,
  hostName,
  othersListed,
  sharing,
  inputRef,
  list,
  onDone,
  onShare
}: {
  bot: Bot
  hostName: string
  othersListed: boolean
  sharing: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  list: Omit<BotTeamShareList, 'sharing' | 'othersListed' | 'removal'>
  onDone: () => void
  onShare: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="flex items-center gap-3 px-6 pt-6 pr-12">
        <BotAvatar bot={bot} className="size-9 rounded-[9px] text-base" />
        <DialogTitle className="min-w-0">
          <span className="block truncate">
            {t('bots.teamShare.title', 'Share {{name}}', { name: bot.name })}
          </span>
        </DialogTitle>
      </div>
      <div className="flex items-center gap-2 px-6 pt-4">
        <TeamShareAddField {...list} inputRef={inputRef} focusedOnOpen />
      </div>
      <div className="scrollbar-sleek min-h-0 max-h-[340px] overflow-y-auto pt-1 pb-2">
        {othersListed ? (
          <h3 className="px-6 pt-4 pb-1 text-xs font-medium text-muted-foreground">
            {t('bots.teamShare.peopleWithAccess', 'People with access')}
          </h3>
        ) : null}
        <TeamSharePeopleList {...list} />
      </div>
      <div className="flex items-center gap-2 border-t border-border px-6 py-4">
        <p className="flex min-w-0 flex-1 items-start gap-1.5 text-xs leading-4 text-muted-foreground">
          <ShieldAlert className={cn('mt-px size-3.5 shrink-0', TONE.high.icon)} aria-hidden />
          <span>
            {t(
              'bots.teamShare.accessWarning',
              'People you share with use {{host}} and your accounts through {{name}}, with the same access you have.',
              { name: bot.name, host: hostName }
            )}
          </span>
        </p>
        {list.staged.length > 0 ? (
          <>
            <Button variant="ghost" disabled={sharing} onClick={list.onCancelStaged}>
              {t('bots.teamShare.cancel', 'Cancel')}
            </Button>
            <Button disabled={sharing} onClick={onShare}>
              {t('bots.teamShare.shareStaged', 'Share')}
            </Button>
          </>
        ) : (
          <Button onClick={onDone}>{t('bots.teamShare.done', 'Done')}</Button>
        )}
      </div>
    </>
  )
}

/** A confirm drawn inside the Share dialog's box: title, body, then Back and the action. */
function StepFrame({
  tile = false,
  title,
  subtitle,
  children,
  start,
  confirmLabel,
  busy = false,
  onBack,
  onConfirm
}: {
  tile?: boolean
  title: string
  subtitle?: string
  children: React.ReactNode
  start?: React.ReactNode
  confirmLabel: string
  busy?: boolean
  onBack: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="flex items-center gap-3 px-6 pt-6 pr-12">
        {tile ? (
          <span
            aria-hidden
            className={cn('grid size-9 shrink-0 place-items-center rounded-[9px]', TONE.high.tile)}
          >
            <ShieldAlert className="size-5" />
          </span>
        ) : null}
        <div className="min-w-0">
          <DialogTitle>{title}</DialogTitle>
          {subtitle ? (
            <div className="truncate text-[13px] leading-normal text-muted-foreground">
              {subtitle}
            </div>
          ) : null}
        </div>
      </div>
      <div className="min-h-0 px-6 pt-4 pb-4">{children}</div>
      <div className="flex items-center gap-2 border-t border-border px-6 py-4">
        {start}
        <span className="flex-1" />
        {/* Back first: a destructive answer is never where focus lands. */}
        <Button variant="ghost" disabled={busy} onClick={onBack} autoFocus>
          {t('bots.teamShare.back', 'Back')}
        </Button>
        <Button variant="destructive" disabled={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </>
  )
}

function GiveAccessStep({
  bot,
  names,
  sharing,
  onBack,
  onGive
}: {
  bot: Bot
  names: readonly string[]
  sharing: boolean
  onBack: () => void
  onGive: () => void
}): React.JSX.Element {
  const t = useTranslate()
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
        name: bot.name
      })
    }
  ]
  return (
    <StepFrame
      tile
      title={
        names.length === 1
          ? t(
              'bots.teamShare.give.titleOne',
              'Give {{person}} access to {{name}} on your computer?',
              {
                person: names[0],
                name: bot.name
              }
            )
          : t(
              'bots.teamShare.give.titleMany',
              'Give {{count}} people access to {{name}} on your computer?',
              { count: names.length, name: bot.name }
            )
      }
      subtitle={names.length > 1 ? teamShareNamesLine(t, names) : undefined}
      confirmLabel={t('bots.teamShare.give.confirm', 'Give access')}
      busy={sharing}
      onBack={onBack}
      onConfirm={onGive}
    >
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
    </StepFrame>
  )
}

function RemoveAccessStep({
  copy,
  onBack,
  onRemove
}: {
  copy: { title: string; description: string; confirmLabel: string }
  onBack: () => void
  onRemove: (dontAskAgain: boolean) => void
}): React.JSX.Element {
  const [dontAskAgain, setDontAskAgain] = useState(false)
  return (
    <StepFrame
      title={copy.title}
      confirmLabel={copy.confirmLabel}
      start={<ConfirmationDontAskAgain checked={dontAskAgain} onCheckedChange={setDontAskAgain} />}
      onBack={onBack}
      onConfirm={() => onRemove(dontAskAgain)}
    >
      <DialogDescription>{copy.description}</DialogDescription>
    </StepFrame>
  )
}
