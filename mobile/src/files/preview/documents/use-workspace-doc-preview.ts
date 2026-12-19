import { parseExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { FILE_MOBILE_DOC_PREVIEW_RUNTIME_CAPABILITY } from '../../../../../src/shared/file-access/files-runtime-capabilities'
import { useOptionalRouteCapability } from '../../../worktree/execution-hosts/use-route-capability'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import { useNativeDocPreviewBridge } from './use-native-doc-preview-bridge'

export function useWorkspaceDocPreview() {
  const bridge = useNativeDocPreviewBridge()
  const supported = useOptionalRouteCapability(FILE_MOBILE_DOC_PREVIEW_RUNTIME_CAPABILITY)
  const executionHost = useWorkspaceExecutionHost()
  const parsedHost = parseExecutionHostId(executionHost)
  return {
    bridge: supported ? bridge : null,
    executionHost: parsedHost?.kind === 'runtime' ? parsedHost.id : undefined
  }
}
