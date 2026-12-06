import { Globe } from 'lucide-react-native'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { MobileNativeChatEventRow } from './MobileNativeChatEventRow'

export function MobileNativeChatBrowserCompletionRow({
  title,
  timestamp,
  fontScale
}: {
  title: string
  timestamp: number | null
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  return (
    <MobileNativeChatEventRow
      icon={
        <Globe size={16} color={colors.mutedForeground} strokeWidth={ICON_STROKE} aria-hidden />
      }
      label={title}
      timestamp={timestamp}
      fontScale={fontScale}
      wordsLines={2}
    >
      {title}
    </MobileNativeChatEventRow>
  )
}
