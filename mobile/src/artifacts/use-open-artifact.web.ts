import { Alert } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { BRIDGE_ARTIFACT_SCREEN_GRANT } from '../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import { stringifyRouteHref } from '../navigation/route-href'
import { openExternalLink } from '../platform/external-links/external-link'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { artifactHref, type MobileArtifact } from './artifact-list'

// The page's CSP refuses the share site, so the app shows an artifact, or on an older app the phone's browser.
export function useOpenArtifact(): { open: (item: MobileArtifact) => void; opensHere: boolean } {
  const t = useMobileTranslation()
  const client = usePageBridgeClient()
  const opensHere =
    client.getShellSession()?.grants.native.includes(BRIDGE_ARTIFACT_SCREEN_GRANT) === true
  const open = async (item: MobileArtifact) => {
    if (opensHere && client.notifyNavigate(stringifyRouteHref(artifactHref(item)))) {
      return
    }
    if (!(await openExternalLink(item.shareUrl))) {
      Alert.alert(t('artifacts.openError', 'Couldn’t open the link'))
    }
  }
  return { open: (item) => void open(item), opensHere }
}
