import { useTranslate } from '@/i18n/use-translate'

/** Shown in the enlarged view when the image cannot be loaded. */
export function NativeChatImageUnavailable(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      role="status"
      className="rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
    >
      {t('components.native-chat.composer.imageUnavailable', 'Preview unavailable')}
    </span>
  )
}
