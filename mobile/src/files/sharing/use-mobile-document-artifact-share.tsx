import { onPageAppInactive } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { Share2 } from 'lucide-react-native'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { createMobileDocumentArtifactRequest } from './mobile-document-artifact-request'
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
  worktreeId: string
  executionHostId?: ExecutionHostId | null
  isCurrent?: () => boolean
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
  const latest = useRef(source)
  latest.current = source
  const active = useRef(true)
  const generation = useRef(0)
  const renderedGeneration = generation.current
  const close = useCallback(() => {
    generation.current++
    setHeld(null)
  }, [])
  useFocusEffect(
    useCallback(() => {
      active.current = true
      return () => {
        active.current = false
        close()
      }
    }, [close])
  )
  useEffect(() => close, [close, source.scope])
  useEffect(() => onPageAppInactive(close), [close])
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
          if (
            !source.client ||
            source.content === null ||
            source.truncated ||
            !active.current ||
            generation.current !== renderedGeneration ||
            latest.current.scope !== source.scope ||
            source.isCurrent?.() === false
          ) {
            return
          }
          const attempt = generation.current
          void createMobileDocumentArtifactRequest(source.client, {
            worktreeId: source.worktreeId,
            path: source.path,
            name: source.name,
            executionHostId: executionHostId ?? source.executionHostId,
            content: source.content,
            contentType
          }).then(
            (request) => {
              if (
                active.current &&
                generation.current === attempt &&
                latest.current.scope === source.scope &&
                source.isCurrent?.() !== false
              ) {
                setHeld({ scope: source.scope, request })
              }
            },
            () => {
              if (
                active.current &&
                generation.current === attempt &&
                latest.current.scope === source.scope
              ) {
                source.showToast(
                  t('files.documentSharing.failed', 'Could not share this artifact. Try again.')
                )
              }
            }
          )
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
