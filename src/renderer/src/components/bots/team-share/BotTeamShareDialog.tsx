// Share an agent with people: a shortcut to the same people list Settings › Sharing draws. The caller
// owns the people, the picks and the search (useBotTeamShareList); this draws them. Share and a
// person's remove confirm in place: the same box swaps its content, its top edge held still.
import { useEffect, useRef, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { ConfirmationDontAskAgain } from '@/components/dismiss/confirmation/ConfirmationDialogSurface'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import type { BotShareLevel } from '#shared/bots/sharing/bot-share-role'
import { TONE } from '../access/bot-access-confirm'
import { BotAvatar } from '../avatars/BotAvatar'
import type { TeamSharePerson } from '#shared/bots/sharing/bot-share-people'
import { teamSharePersonName } from './bot-team-share-people'
import { TeamShareAddField } from './BotTeamShareAddField'
import { TeamShareEveryoneRow, TeamSharePeopleList } from './BotTeamShareRows'
import { teamShareWarning } from './team-share-warning'
import {
  GiveAccessFacts,
  GiveAccessTile,
  giveAccessWords,
  type GiveAccessAsk
} from './give-access-confirm'
import type { BotTeamShareList } from './use-bot-team-share-list'
import type { RemovableTeammate } from './use-remove-teammate-access'

// Give access is the list's own ask (`giveAsk`), so no way of sharing skips it.
type Step = { kind: 'form' } | { kind: 'remove'; person: RemovableTeammate }

export function BotTeamShareDialog({
  bot,
  hostName,
  onClose,
  onShared,
  sharing = false,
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
  // A resized window re-centers the box, so a step's buttons never sit below it.
  useEffect(() => {
    if (pinnedTop === null) {
      return
    }
    const unpin = (): void => setPinnedTop(null)
    window.addEventListener('resize', unpin)
    return () => window.removeEventListener('resize', unpin)
  }, [pinnedTop])
  const pin = (): void => {
    const top = contentRef.current?.getBoundingClientRect().top
    if (pinnedTop === null && top !== undefined) {
      setPinnedTop(top)
    }
  }
  const backToForm = (): void => {
    setStep({ kind: 'form' })
    // The field is drawn afresh; focus goes back to it, as on open.
    requestAnimationFrame(() => inputRef.current?.focus())
  }
  const go = (next: Step): void => {
    pin()
    if (next.kind === 'form') {
      backToForm()
    } else {
      setStep(next)
    }
  }
  const shown = list.giveAsk ? 'give' : step.kind
  const onRemove = (person: TeamSharePerson): void => {
    const removable = { shareId: person.key, name: teamSharePersonName(person) }
    if (removal.asks()) {
      go({ kind: 'remove', person: removable })
    } else {
      void removal.remove(removable)
    }
  }
  const share = async (): Promise<void> => {
    pin()
    if (await list.onShare()) {
      onShared()
    } else {
      backToForm()
    }
  }
  // Esc, ✕ or a press outside on a confirm step answers Back; only the form closes the dialog.
  const dismiss = (): void => {
    if (list.giveAsk) {
      if (!sharing) {
        list.answerGive(false)
      }
    } else if (step.kind === 'remove') {
      backToForm()
    } else {
      onClose()
    }
  }
  // Like a first share: Give access closes the dialog; Back or a failure stays.
  const shareAgain = async (
    person: Extract<TeamSharePerson, { kind: 'account' }>
  ): Promise<boolean> => {
    pin()
    const shared = await list.onShareAgain(person)
    if (shared) {
      onShared()
    } else {
      backToForm()
    }
    return shared
  }
  // Make Admin asks in this box; then the list is back, with their new level.
  const { onSetLevel } = list
  const setLevel = onSetLevel
    ? async (person: TeamSharePerson, level: BotShareLevel): Promise<boolean> => {
        if (level === 'member') {
          return onSetLevel(person, level)
        }
        pin()
        const saved = await onSetLevel(person, level)
        backToForm()
        return saved
      }
    : undefined
  return (
    <Dialog open onOpenChange={(next) => !next && dismiss()}>
      <DialogContent
        ref={contentRef}
        size="flush"
        surface="security"
        className="max-h-[calc(100dvh-2rem)] grid-rows-[minmax(0,1fr)] sm:max-w-[520px]"
        style={
          pinnedTop === null
            ? undefined
            : {
                top: pinnedTop,
                translate: '-50% 0',
                maxHeight: `calc(100dvh - ${pinnedTop}px - 1rem)`
              }
        }
        aria-describedby={undefined}
        // The field, not a chip's ✕, takes focus on open.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          inputRef.current?.focus()
        }}
      >
        <div
          key={shown}
          className={cn(
            'grid min-h-0 grid-cols-[minmax(0,1fr)] wrap-anywhere',
            shown === 'form' && 'grid-rows-[auto_auto_minmax(0,1fr)_auto]',
            // Only a step change fades; the box's own open animation covers the first form.
            pinnedTop !== null && 'animate-in fade-in-0 duration-200'
          )}
        >
          {list.giveAsk ? (
            <GiveAccessStep
              agent={bot.name}
              ask={list.giveAsk}
              sharing={sharing}
              onBack={() => list.answerGive(false)}
              onGive={() => list.answerGive(true)}
            />
          ) : step.kind === 'form' ? (
            <ShareForm
              bot={bot}
              hostName={hostName}
              sharing={sharing}
              inputRef={inputRef}
              list={{ ...list, onRemove, onShareAgain: shareAgain, onSetLevel: setLevel }}
              onDone={onClose}
              onShare={() => void share()}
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
  sharing,
  inputRef,
  list,
  onDone,
  onShare
}: {
  bot: Bot
  hostName: string
  sharing: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  list: Omit<BotTeamShareList, 'sharing' | 'removal'>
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
        {list.everyone ? (
          <ul className="pt-2">
            <TeamShareEveryoneRow
              everyone={list.everyone}
              agent={bot.name}
              hostName={hostName}
              levels={list.showsLevels}
            />
          </ul>
        ) : null}
        {list.people.length > 0 ? (
          <h3 className="px-6 pt-4 pb-1 text-xs font-medium text-muted-foreground">
            {list.beyondTeam
              ? t('bots.teamShare.fullAccess', 'Full access')
              : t('bots.teamShare.peopleWithAccess', 'People with access')}
          </h3>
        ) : null}
        <TeamSharePeopleList {...list} agent={bot.name} />
      </div>
      <div className="flex items-center gap-2 border-t border-border px-6 py-4">
        <p className="flex min-w-0 flex-1 items-start gap-1.5 text-xs leading-4 text-muted-foreground">
          <ShieldAlert className={cn('mt-px size-3.5 shrink-0', TONE.high.icon)} aria-hidden />
          <span>
            {teamShareWarning(
              t,
              bot.name,
              hostName,
              list.everyone,
              list.showsLevels,
              list.ownersName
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
        {tile ? <GiveAccessTile /> : null}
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
  agent,
  ask,
  sharing,
  onBack,
  onGive
}: {
  agent: string
  ask: GiveAccessAsk
  sharing: boolean
  onBack: () => void
  onGive: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { title, subtitle, confirmLabel } = giveAccessWords(t, agent, ask)
  return (
    <StepFrame
      tile
      title={title}
      subtitle={subtitle}
      confirmLabel={confirmLabel}
      busy={sharing}
      onBack={onBack}
      onConfirm={onGive}
    >
      <GiveAccessFacts t={t} agent={agent} level={ask.level} owner={ask.owner} />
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
