import { Globe } from '../../../../components/icons/app-icons'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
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
  const colors = useMobileColors()
  return (
    <MobileNativeChatEventRow
      icon={<Globe size={14} color={colors.textMuted} aria-hidden />}
      label={title}
      timestamp={timestamp}
      fontScale={fontScale}
      wordsLines={2}
    >
      {title}
    </MobileNativeChatEventRow>
  )
}
