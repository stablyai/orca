import type { ReactNode, RefObject } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useTranslate } from '@/i18n/use-translate'

/** The find bar's look, shared by Find in chat and the message box's own find. */
export function NativeChatFindBarView({
  barRef,
  inputRef,
  className,
  label,
  query,
  onQueryChange,
  status,
  canStep,
  onStep,
  onClose,
  actions,
  below
}: {
  barRef?: RefObject<HTMLDivElement | null>
  inputRef: RefObject<HTMLInputElement | null>
  /** Where the bar sits: an overlay on the transcript, or a row in the message box. */
  className: string
  label: string
  query: string
  onQueryChange: (query: string) => void
  status: string
  canStep: boolean
  onStep: (direction: 1 | -1) => void
  onClose: () => void
  /** Extra buttons before Close. */
  actions?: ReactNode
  /** A full-width row under the find row. */
  below?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const previousLabel = t('components.native-chat.find.previousMatch', 'Previous match')
  const nextLabel = t('components.native-chat.find.nextMatch', 'Next match')
  const closeLabel = t('components.native-chat.find.close', 'Close')

  return (
    <div
      ref={barRef}
      role="search"
      // The chat sends clicks on its plain surface to the composer; the bar's are its own.
      data-native-chat-typing-redirect-ignore="true"
      data-native-chat-find-bar="true"
      className={cn(
        'flex items-center gap-1 rounded-lg border border-border bg-popover/95 px-2 py-1 text-popover-foreground shadow-floating backdrop-blur-sm',
        below && 'flex-wrap',
        className
      )}
      onMouseDown={(event) => {
        // A press on the count or padding keeps typing in the find input.
        if (!(event.target instanceof Element) || !event.target.closest('button, input')) {
          event.preventDefault()
          inputRef.current?.focus()
        }
      }}
      onKeyDown={(event) => {
        // Buttons keep their own Enter (Previous, Close); only the input steps.
        if (event.key === 'Enter' && event.target === inputRef.current) {
          event.preventDefault()
          onStep(event.shiftKey ? -1 : 1)
        }
      }}
    >
      <ImeInput
        ref={inputRef}
        type="text"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        className="min-w-0 flex-1 border-none bg-transparent text-sm text-popover-foreground outline-none placeholder:text-muted-foreground"
      />
      <span
        aria-live="polite"
        className="max-w-[55%] shrink-0 px-1 text-xs tabular-nums text-muted-foreground"
      >
        {status}
      </span>
      <div className="mx-0.5 h-4 w-px bg-border" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={() => onStep(-1)}
        disabled={!canStep}
        className="shrink-0"
        title={previousLabel}
        aria-label={previousLabel}
      >
        <ChevronUp size={14} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={() => onStep(1)}
        disabled={!canStep}
        className="shrink-0"
        title={nextLabel}
        aria-label={nextLabel}
      >
        <ChevronDown size={14} />
      </Button>
      {actions}
      <div className="mx-0.5 h-4 w-px bg-border" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={onClose}
        className="shrink-0"
        title={closeLabel}
        aria-label={closeLabel}
      >
        <X size={14} />
      </Button>
      {below ? <div className="basis-full">{below}</div> : null}
    </div>
  )
}
