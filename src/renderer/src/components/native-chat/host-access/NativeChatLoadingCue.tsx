import { useTranslate } from '@/i18n/use-translate'

/** Delay the loading text so fast initial reads paint no cue. */
export function NativeChatLoadingCue(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      data-native-chat-loading-cue="true"
      className="flex h-full w-full items-center justify-center text-sm text-chat-foreground-faint transition-opacity delay-250 duration-0 starting:opacity-0"
    >
      {t('components.native-chat.state.loading.label', 'Loading chat…')}
    </div>
  )
}
