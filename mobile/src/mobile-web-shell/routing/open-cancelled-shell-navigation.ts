import { Alert } from 'react-native'
import type { MobileWebShellExternalNavigationPayload } from '../../../modules/orca-mobile-web-shell/src/index'
import type { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { cancelledShellNavigationTarget } from './cancelled-navigation-target'

export function openCancelledShellNavigation(
  { url, confirm }: MobileWebShellExternalNavigationPayload,
  t: ReturnType<typeof useMobileTranslation>,
  open: (url: string) => void,
  pageFocused: boolean
): void {
  if (!pageFocused) {
    return
  }
  const target = cancelledShellNavigationTarget(url)
  if (!target) {
    return
  }
  if (!confirm) {
    open(target)
    return
  }
  Alert.alert(t('components.htmlPreview.openLink', 'Open external link?'), target, [
    { text: t('common.cancel', 'Cancel'), style: 'cancel' },
    { text: t('components.htmlPreview.openLinkConfirm', 'Open link'), onPress: () => open(target) }
  ])
}
