import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Banner } from '../ui/components/Banner'

export function AppUpdateCard(props: {
  version: string
  onPress: () => void
  onDismiss: () => void
}) {
  const t = useMobileTranslation()
  return (
    <Banner
      tone="info"
      className="mx-4 mt-6"
      title={t('home.appUpdateCard.title', 'Orca {{version}} is available', {
        version: props.version
      })}
      action={{ label: t('home.appUpdateCard.update', 'Update'), onPress: props.onPress }}
      onDismiss={props.onDismiss}
      dismissAccessibilityLabel={t(
        'home.appUpdateCard.dismissAccessibilityLabel',
        'Dismiss Orca {{version}} update',
        { version: props.version }
      )}
    />
  )
}
