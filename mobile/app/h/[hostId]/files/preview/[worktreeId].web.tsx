import { withWorkspaceRoute } from '../../../../../src/navigation/workspace-route'
import { useLocalSearchParams } from 'expo-router'
import { useMobileTranslation } from '../../../../../src/i18n/use-mobile-translation'
import { MobileFilePreviewScreen } from '../../../../../src/files/MobileFilePreviewScreen'
import { normalizeMobileFilePreviewRouteParams } from '../../../../../src/files/preview/mobile-file-preview-route'

// Render screen directly: native sibling imports a shell module that throws in browsers, and manifest imports every route.
export default withWorkspaceRoute(function MobileFilePreviewRoute() {
  const t = useMobileTranslation()
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
    worktreeIdFull?: string | string[]
    relativePath?: string | string[]
    source?: string | string[]
    absolutePath?: string | string[]
    grantId?: string | string[]
    terminal?: string | string[]
    pathText?: string | string[]
    cwd?: string | string[]
    nativeChatTab?: string | string[]
    nativeChatSession?: string | string[]
    line?: string | string[]
    column?: string | string[]
    name?: string | string[]
    worktreeName?: string | string[]
  }>()
  // The composite worktree id (uuid::path) loses its ::path half as a path segment; the full id travels in query and wins.
  const worktreeIdParam =
    (typeof params.worktreeIdFull === 'string' && params.worktreeIdFull) ||
    (typeof params.worktreeId === 'string' && params.worktreeId) ||
    undefined
  return (
    <MobileFilePreviewScreen
      route={normalizeMobileFilePreviewRouteParams({ ...params, worktreeId: worktreeIdParam }, t)}
    />
  )
})
