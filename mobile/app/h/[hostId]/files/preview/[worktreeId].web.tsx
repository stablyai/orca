import { withWorkspaceRoute } from '../../../../../src/navigation/workspace-route'
import { useMobileFilePreviewParams } from '../../../../../src/files/preview/use-mobile-file-preview-params'
import { useMobileTranslation } from '../../../../../src/i18n/use-mobile-translation'
import { MobileFilePreviewScreen } from '../../../../../src/files/MobileFilePreviewScreen'
import { normalizeMobileFilePreviewRouteParams } from '../../../../../src/files/preview/mobile-file-preview-route'

// Render screen directly: native sibling imports a shell module that throws in browsers, and manifest imports every route.
export default withWorkspaceRoute(function MobileFilePreviewRoute() {
  const t = useMobileTranslation()
  const params = useMobileFilePreviewParams()
  return <MobileFilePreviewScreen route={normalizeMobileFilePreviewRouteParams(params, t)} />
})
