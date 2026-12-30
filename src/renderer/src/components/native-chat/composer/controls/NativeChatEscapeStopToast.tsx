import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** Says a second Escape stops the turn. Floats above the message box and any notice on it: the app's own toasts would cover Stop. */
export function NativeChatEscapeStopToast({ shown }: { shown: boolean }): React.JSX.Element {
  const t = useTranslate()
  const text = t('components.native-chat.composer.escapeAgainToStop', 'Press Esc again to stop')
  return (
    <>
      <span role="status" className="sr-only">
        {shown ? text : null}
      </span>
      <div
        aria-hidden
        data-native-chat-escape-toast={shown ? 'shown' : 'hidden'}
        className={cn(
          'pointer-events-none absolute right-0 bottom-full z-20 mb-2 w-max max-w-full rounded-lg border border-(--notice-border) bg-(--notice-surface) px-3 py-2 text-sm text-popover-foreground shadow-notice transition-[opacity,translate,visibility] duration-150 ease-out motion-reduce:transition-none',
          !shown && 'invisible translate-y-1 opacity-0'
        )}
      >
        {text}
      </div>
    </>
  )
}
