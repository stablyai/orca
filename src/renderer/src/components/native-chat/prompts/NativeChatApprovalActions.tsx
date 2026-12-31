import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { ChatApproval } from '#shared/native-chat/input/native-chat-interactive-prompt'
import { NativeChatApprovalReplyFooter } from './NativeChatApprovalReplyFooter'
import type { NativeChatApprovalDeclineWords } from './use-native-chat-approval-decline-words'

export type NativeChatApprovalOptionLook = { primary: boolean; ghost: boolean }

/** An approval card's answers: a row under the request, or, where the card takes words, a footer
 *  that reads toward its default (rightmost) and keeps only the decline once words are typed. */
export function NativeChatApprovalActions({
  answersRef,
  approval,
  url,
  declineWords,
  onEnterWords,
  quiet,
  stacked,
  wrapOptions,
  renderOption,
  onOpenTerminal,
  details
}: {
  answersRef: React.RefObject<HTMLDivElement | null>
  approval: ChatApproval
  url: string | null
  declineWords: NativeChatApprovalDeclineWords | undefined
  onEnterWords: (event: React.KeyboardEvent) => void
  quiet: boolean
  stacked: boolean
  wrapOptions: boolean
  renderOption: (
    opt: ChatApproval['options'][number],
    i: number,
    look: NativeChatApprovalOptionLook
  ) => React.JSX.Element
  onOpenTerminal?: () => void
  /** The quiet card's Details toggle, when its request is cut short. */
  details: { open: boolean; setOpen: (open: boolean) => void } | null
}): React.JSX.Element {
  const t = useTranslate()
  const detailsToggle = details ? (
    <button
      type="button"
      aria-expanded={details.open}
      onClick={() => details.setOpen(!details.open)}
      className="inline-flex h-8 items-center gap-0.5 rounded-md px-1.5 text-xs font-medium text-chat-foreground-faint transition-colors hover:bg-chat-foreground/5 hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {t('components.native-chat.notices.details', 'Details')}
      <ChevronDown className={cn('size-3.5', details.open && 'rotate-180')} aria-hidden />
    </button>
  ) : null
  if (declineWords) {
    const typed = declineWords.value.trim() !== ''
    const footerOptions = approval.options
      .map((opt, i) => ({ opt, i }))
      .filter(({ opt }) => !typed || opt.send === declineWords.optionId)
      .toReversed()
    return (
      <NativeChatApprovalReplyFooter
        answersRef={answersRef}
        words={declineWords}
        onEnter={onEnterWords}
        wrapOptions={wrapOptions}
        leading={detailsToggle}
      >
        {footerOptions.map(({ opt, i }) => {
          const declines = opt.send === declineWords.optionId
          return renderOption(opt, i, {
            primary: typed ? declines : i === 0 && !approval.neutralOptions,
            ghost: false
          })
        })}
      </NativeChatApprovalReplyFooter>
    )
  }
  return (
    <div
      ref={answersRef}
      data-native-chat-approval-actions="true"
      data-native-chat-dock-pinned={stacked ? undefined : ''}
      className={cn(
        'flex shrink-0 flex-wrap',
        quiet ? 'gap-1.5' : 'gap-2',
        wrapOptions && '[&>button]:h-auto [&>button]:min-h-8 [&>button]:py-1'
      )}
    >
      {approval.options.map((opt, i) =>
        renderOption(opt, i, { primary: i === 0 && !approval.neutralOptions, ghost: url !== null })
      )}
      {approval.options.length === 0 && onOpenTerminal ? (
        <button
          type="button"
          onClick={onOpenTerminal}
          className={cn(
            'rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            quiet ? 'h-8 px-3 text-xs font-medium' : 'px-4 py-1.5 text-sm font-semibold'
          )}
        >
          {t('components.native-chat.question.openTerminal', 'Answer in terminal')}
        </button>
      ) : null}
      {detailsToggle}
    </div>
  )
}
