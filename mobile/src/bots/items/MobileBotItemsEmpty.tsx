import { Inbox } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileStateView } from '../../components/feedback/MobileStateView'

export function MobileBotItemsEmpty({
  botName,
  onOpenHome
}: {
  botName: string
  onOpenHome: (() => void) | undefined
}) {
  const t = useMobileTranslation()
  return (
    <MobileStateView
      icon={Inbox}
      title={t('bots.items.empty.title', 'No items yet')}
      message={t('bots.items.empty.work', '{{bot}}’s tasks and questions will appear here.', {
        bot: botName
      })}
      action={
        onOpenHome
          ? { label: t('bots.items.empty.openHome', 'Open Home Chat'), onPress: onOpenHome }
          : null
      }
    />
  )
}
