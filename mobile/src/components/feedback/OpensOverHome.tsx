import { Maximize2 } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileStateView } from './MobileStateView'

/** In place of what can't be drawn beside Home, such as a streamed browser tab. */
export function OpensOverHome({ onOpen }: { onOpen: () => void }) {
  const t = useMobileTranslation()
  return (
    <MobileStateView
      icon={Maximize2}
      title={t('home.beside.opensFullScreen', 'This opens full screen')}
      action={{ label: t('common.open', 'Open'), onPress: onOpen }}
    />
  )
}
