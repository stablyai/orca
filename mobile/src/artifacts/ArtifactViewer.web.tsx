import { Alert } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { openExternalLink } from '../platform/external-links/external-link'
import type { MobileArtifact } from './artifact-list'

// The shell's CSP refuses the share site in a frame or a fetch, so the page has nowhere to show it.
export const ARTIFACTS_OPEN_HERE = false

export function useArtifactViewer() {
  const t = useMobileTranslation()
  const open = async (item: MobileArtifact) => {
    if (!(await openExternalLink(item.shareUrl))) {
      Alert.alert(t('artifacts.openError', 'Couldn’t open the link'))
    }
  }
  return { open, close: () => {}, viewer: null }
}
