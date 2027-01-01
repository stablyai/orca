import { useTranslate } from '@/i18n/use-translate'

export function LinearAttributeLoadFailure(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="px-2 py-2 text-xs text-muted-foreground">
      {t('components.native-chat.mcp.readFailed', 'Couldn’t load')}
    </div>
  )
}
