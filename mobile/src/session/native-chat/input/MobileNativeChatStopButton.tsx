import Svg, { Rect } from 'react-native-svg'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { triggerSelection } from '../../../platform/haptics/haptics'
import { IconButton } from '../../../ui/components/IconButton'
import type { UiIcon } from '../../../ui/icon'
import { MobileNativeChatPendingDisc } from './MobileNativeChatPendingDisc'

// A filled stop square centred on the 24 grid.
const StopGlyph: UiIcon = ({ size = 24, color }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24">
    <Rect x={7} y={7} width={10} height={10} rx={2} fill={color} />
  </Svg>
)

// held tracks this phone’s in-flight Stop request, not the host’s stopping status.
export function MobileNativeChatStopButton({
  onStop,
  held
}: {
  onStop?: () => void
  held: boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  if (held) {
    return (
      <MobileNativeChatPendingDisc
        label={t('chat.stopButton.stoppingState', 'Stopping…')}
        variant="tonal"
      />
    )
  }
  return (
    <IconButton
      icon={StopGlyph}
      variant="tonal"
      accessibilityLabel={t('chat.stopButton.stopAgent', 'Stop the agent')}
      onPress={() => {
        // Every Stop press sends; a terminal chat's Stop ends the turn at once, so it has no wait to show.
        if (onStop) {
          triggerSelection()
          onStop()
        }
      }}
    />
  )
}
