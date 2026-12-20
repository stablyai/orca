import { Circle, Hourglass } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'

/** Delay the loading animation so fast initial reads paint no cue. */
export function NativeChatLoadingCue(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      aria-label={t('components.native-chat.state.loading.label', 'Loading chat')}
      data-native-chat-loading-cue="true"
      className="flex h-full w-full items-center justify-center animate-in fade-in delay-250 [--tw-animation-fill-mode:backwards]"
    >
      <span className="relative size-5 shrink-0 text-chat-foreground-faint motion-reduce:hidden">
        <Circle aria-hidden="true" className="absolute inset-0 size-full opacity-25" />
        <SpinnerFrame className="absolute inset-0">
          {/* Lucide Circle's circumference is ~63, so 16 draws a quarter arc and 63 prevents repetition. */}
          <Circle className="size-full" strokeDasharray="16 63" />
        </SpinnerFrame>
      </span>
      <Hourglass
        aria-hidden="true"
        className="size-5 text-chat-foreground-faint motion-safe:hidden"
      />
    </div>
  )
}
