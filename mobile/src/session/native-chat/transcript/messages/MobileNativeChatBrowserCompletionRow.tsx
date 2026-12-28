import { Globe } from 'lucide-react-native'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { EVENT_GLYPH_SIZE, MobileNativeChatEventRow } from './MobileNativeChatEventRow'

export function MobileNativeChatBrowserCompletionRow({
  title,
  timestamp,
  fontScale
}: {
  title: string
  timestamp: number | null
  fontScale: number
}): React.JSX.Element {
  const colors = useMobileColors()
  return (
    <MobileNativeChatEventRow
      icon={<Globe size={EVENT_GLYPH_SIZE} color={colors.textMuted} aria-hidden />}
      label={title}
      timestamp={timestamp}
      fontScale={fontScale}
      wordsLines={2}
    >
      {title}
    </MobileNativeChatEventRow>
  )
}
