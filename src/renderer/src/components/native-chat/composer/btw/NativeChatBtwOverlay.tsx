import { Loader2, MessageSquareQuote, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatBtwState } from './use-native-chat-btw'

export function NativeChatBtwOverlay({
  state,
  onDismiss
}: {
  state: NativeChatBtwState
  onDismiss: () => void
}) {
  const t = useTranslate()
  const closeLabel = t('components.native-chat.btw.close', 'Close side question (Esc)')

  return (
    <div
      data-testid="native-chat-btw-overlay"
      role="status"
      aria-live="polite"
      className="mb-2 rounded-lg border border-border/80 bg-popover/95 px-3 py-2.5 text-xs shadow-sm backdrop-blur-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <MessageSquareQuote className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="font-medium text-foreground">/btw</span>
          <span className="truncate">{state.question}</span>
          {state.status === 'done' && (state.inFlightTools ?? 0) > 0 ? (
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
              {t('components.native-chat.btw.activeTools', '{{count}} active', {
                count: state.inFlightTools
              })}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={closeLabel}
          title={closeLabel}
          className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="scrollbar-sleek mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap break-words leading-relaxed text-foreground">
        {state.status === 'loading' ? (
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>{t('components.native-chat.btw.loading', 'Reading current session state…')}</span>
          </div>
        ) : state.status === 'error' ? (
          <p className="text-destructive">{state.error}</p>
        ) : (
          <p>{state.answer}</p>
        )}
      </div>
    </div>
  )
}
