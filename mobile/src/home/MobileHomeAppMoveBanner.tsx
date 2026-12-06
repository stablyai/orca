import { openAppMoveScreen, playStoreAvailable } from '../app-move/app-move-gate'
import { isRetiredGithubAndroidApp } from '../app-update/app-update-runtime'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Banner } from '../ui/components/Banner'

/** Not dismissible: the retired GitHub app gets no more updates, so Home keeps pointing at the new one. */
export function MobileHomeAppMoveBanner() {
  const t = useMobileTranslation()
  if (!isRetiredGithubAndroidApp) {
    return null
  }
  const title = playStoreAvailable
    ? t('appMove.play.title', 'Orca is now on Google Play')
    : t('appMove.download.title', 'Get the new Orca app')
  return (
    <Banner
      tone="info"
      className="mx-4 mt-1 mb-2"
      title={title}
      action={{
        label: t('appMove.banner.seeHowToSwitch', 'See how to switch'),
        onPress: openAppMoveScreen
      }}
    />
  )
}
