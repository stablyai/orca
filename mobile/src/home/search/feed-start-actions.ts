import { Plus } from 'lucide-react-native'
import type { Translate } from '../../i18n/mobile-i18n'
import { HomeBotIcon } from '../tabs/home-tab-icons'

export function feedStartActions(
  t: Translate,
  props: {
    onNewWorkspace?: () => void
    onNewBot?: () => void
  }
) {
  return [
    props.onNewWorkspace
      ? {
          key: 'workspace',
          title: t('home.search.newWorkspace', 'New workspace'),
          icon: Plus,
          onPress: props.onNewWorkspace
        }
      : null,
    props.onNewBot
      ? {
          key: 'bot',
          title: t('home.search.newBot', 'New bot'),
          icon: HomeBotIcon,
          onPress: props.onNewBot
        }
      : null
  ].filter((start) => start !== null)
}
