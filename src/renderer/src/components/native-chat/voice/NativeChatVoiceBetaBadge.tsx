import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'

/** Marks Codex Voice mode as beta: it rides Codex's experimental realtime API. */
export function NativeChatVoiceBetaBadge(): React.JSX.Element {
  const t = useTranslate()
  return (
    <Badge variant="paneLabel" className="shrink-0">
      {t('components.native-chat.voice.beta', 'Beta')}
    </Badge>
  )
}
