import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { Share2 } from 'lucide-react-native'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import {
  getRuntimePathBasename,
  isRuntimePathAbsolute
} from '../../../../src/shared/file-access/cross-platform-path'
import { fileArtifactSourceKey } from '../../../../src/shared/artifacts/file-artifact-source-key'
import type { ArtifactWriteRequest } from '../../../../src/shared/artifacts/artifacts'
import { isMarkdownPath } from '../explorer/file-tree'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
const MobileDocumentArtifactSheet = lazy(() =>
  import('./MobileDocumentArtifactSheet').then((module) => ({
    default: module.MobileDocumentArtifactSheet
  }))
)

type Source = {
  scope: string
  ownerKey: string
  path: string
  name: string
  content: string | null
  truncated: boolean
  client: UnvalidatedRpcRequestPort | null
  showToast: (text: string) => void
}
export function useMobileDocumentArtifactShare(source: Source) {
  const t = useMobileTranslation()
  const executionHostId = useWorkspaceExecutionHost()
  const [held, setHeld] = useState<{ scope: string; request: ArtifactWriteRequest } | null>(null)
  const close = useCallback(() => setHeld(null), [])
  useFocusEffect(useCallback(() => close, [close]))
  useEffect(() => close, [close, source.scope])
  const kind = classifyMobileArtifact(source.path)
  const contentType = isMarkdownPath(source.path)
    ? 'text/markdown'
    : kind === 'html'
      ? 'text/html'
      : null
  const action: ActionSheetAction | null = contentType
    ? {
        id: 'shareArtifact',
        label: t('files.documentSharing.artifact', 'Share as artifact'),
        icon: Share2,
        disabled:
          !source.client ||
          source.content === null ||
          source.content.length === 0 ||
          source.truncated,
        hint: source.truncated
          ? t(
              'files.documentSharing.completeOnly',
              'Open the complete document before sharing an artifact.'
            )
          : undefined,
        closeBeforePress: true,
        onPress: () => {
          if (!contentType || source.content === null || source.truncated) {
            return
          }
          const sourceKey = fileArtifactSourceKey(
            { executionHostId: executionHostId ?? 'local', runtimeEnvironmentId: null },
            source.path
          )
          setHeld({
            scope: source.scope,
            request: {
              sourceKey: isRuntimePathAbsolute(source.path)
                ? sourceKey
                : JSON.stringify([source.ownerKey, sourceKey]),
              content: source.content,
              contentType,
              fileName: getRuntimePathBasename(source.path) || source.name
            }
          })
        }
      }
    : null
  return {
    action,
    sheet:
      held?.scope === source.scope ? (
        <Suspense fallback={null}>
          <MobileDocumentArtifactSheet
            key={held.request.sourceKey}
            client={source.client}
            request={held.request}
            onClose={close}
            showToast={source.showToast}
          />
        </Suspense>
      ) : null
  }
}
