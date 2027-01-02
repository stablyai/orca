import { useAppStore } from '@/store/index'
import { captureLinkOpenIntent } from '@/lib/links/placement/link-open-intent'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { useContext, useEffect, useRef, useState } from 'react'
import { SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { ArtifactPublishButton } from '@/components/artifacts/ArtifactPublishButton'
import {
  ArtifactPublishPreparationError,
  type PreparedArtifactRequest
} from '@/components/artifacts/artifact-publish-flow'
import { withSharedVisualImages } from './native-chat-visual-share'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { fileArtifactSourceKey } from '@/lib/files/artifacts/file-artifact-source-key'
import { openFileInBrowserTab } from '@/lib/browser/documents/file-preview'
import { basename } from '@/lib/path'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import {
  NATIVE_CHAT_VISUAL_HEADER_HEIGHT,
  NATIVE_CHAT_VISUAL_RESERVED_HEIGHT,
  NativeChatVisualFrame,
  peekRememberedVisualHeight
} from './NativeChatVisualFrame'
import { observeTranscriptVisibility } from '../images/native-chat-image-visibility'
import { NativeChatForwardedGestureContext } from '../../viewport/scroll/native-chat-reader-scroll-input'
import { useNativeChatPaneVisible } from '../../pane/ownership/native-chat-pane-lifetime'
import {
  nativeChatVisualKey,
  peekCachedNativeChatVisual,
  readNativeChatVisualFile
} from './native-chat-visual-read-client'
import { useNativeChatVisualDocument } from './use-native-chat-visual-document'
import { isNativeChatVisualImageFileName } from '#shared/native-chat/visuals/native-chat-visual-directive'
import type { ArtifactWriteRequest } from '#shared/artifacts/artifacts'
import type { NativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'

export function NativeChatVisualUnavailable(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="my-2 text-xs text-chat-foreground-faint last:mb-0">
      {t('components.native-chat.visualUnavailable', 'Visualization unavailable')}
    </p>
  )
}

/** Opens the visual like any HTML file of the chat's workspace: rendered, its source a click away. */
function openNativeChatVisualFile(owner: NativeChatVisualOwner, path: string): void {
  const isCurrentRequest = beginLinkOpenRequest()
  const linkIntent = captureLinkOpenIntent(useAppStore.getState(), owner.worktreeId, owner.tabId)
  const plan = openFileInBrowserTab({
    filePath: path,
    worktreeId: owner.worktreeId,
    ...(owner.tabId ? { linkContext: { linkIntent, isCurrentRequest } } : {})
  })
  if (plan.status === 'unsupported') {
    toast.error(plan.message)
  }
}

/** The file's own key on the chat's host, so Share here and on the opened file update one link. */
function nativeChatVisualShareKey(owner: NativeChatVisualOwner, path: string): string {
  return fileArtifactSourceKey(
    {
      executionHostId: getRuntimeTargetHostId(owner.target),
      runtimeEnvironmentId: runtimeTargetEnvironmentId(owner.target)
    },
    path
  )
}

/** Publishes the file as saved now with its images filled in, never the copy on screen; a failed read publishes nothing. */
async function readNativeChatVisualShareRequest(
  owner: NativeChatVisualOwner,
  file: string
): Promise<ArtifactWriteRequest | PreparedArtifactRequest> {
  const { target, sessionId } = owner
  const outcome = await readNativeChatVisualFile({ target, sessionId, file })
  if (!outcome.ok) {
    throw new ArtifactPublishPreparationError('visual-unreadable')
  }
  const name = basename(outcome.document.path)
  const isImage = isNativeChatVisualImageFileName(name)
  const request: ArtifactWriteRequest = {
    sourceKey: nativeChatVisualShareKey(owner, outcome.document.path),
    content: outcome.document.html,
    contentType: 'text/html',
    fileName: isImage ? `${name}.html` : name
  }
  const prepared = await withSharedVisualImages(request, {
    target,
    path: outcome.document.path,
    sessionId
  })
  // A missing sole image would publish only a placeholder.
  if (isImage && ('notice' in prepared || prepared.content === request.content)) {
    throw new ArtifactPublishPreparationError('visual-unreadable')
  }
  return prepared
}

/** Mount near the viewport, then keep the frame mounted so interactive state survives scrolling away. */
export function NativeChatInlineVisual({
  owner,
  file,
  title
}: {
  owner: NativeChatVisualOwner
  file: string
  title: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const boxRef = useRef<HTMLDivElement | null>(null)
  // The card outlives its iframe when the chat is hidden.
  const [savedState, setSavedState] = useState<{ key: string; value: string } | null>(null)
  const visualKey = nativeChatVisualKey({ target: owner.target, sessionId: owner.sessionId, file })
  const [near, setNear] = useState(
    () =>
      peekCachedNativeChatVisual({
        target: owner.target,
        sessionId: owner.sessionId,
        file
      }) !== null
  )
  const [retired, setRetired] = useState(false)
  const isVisible = useNativeChatPaneVisible()
  const forwardGesture = useContext(NativeChatForwardedGestureContext)
  const state = useNativeChatVisualDocument(
    { target: owner.target, sessionId: owner.sessionId, file },
    near && isVisible
  )

  useEffect(() => {
    const element = boxRef.current
    if (!element || near) {
      return
    }
    return observeTranscriptVisibility(element, (visible) => {
      if (visible) {
        setNear(true)
      }
    })
  }, [near])

  if (retired || state.status === 'unavailable') {
    return <NativeChatVisualUnavailable />
  }
  const stateKey =
    state.status === 'ready'
      ? JSON.stringify([
          getRuntimeTargetHostId(owner.target),
          owner.sessionId,
          file,
          state.document.path,
          state.document.revision
        ])
      : ''
  const label = title ?? file
  const openLabel = t('components.native-chat.visualOpenInNewTab', 'Open in new tab')
  const rememberedHeight = peekRememberedVisualHeight(visualKey)
  const placeholderHeight =
    rememberedHeight !== undefined
      ? rememberedHeight + NATIVE_CHAT_VISUAL_HEADER_HEIGHT
      : NATIVE_CHAT_VISUAL_RESERVED_HEIGHT

  return (
    <div ref={boxRef} className="mt-1 mb-3 last:mb-0">
      {state.status === 'ready' && near && isVisible ? (
        <>
          {/* Above the frame, not over it: the page owns every pixel of its box. */}
          <div className="-mr-1.5 mb-1 flex items-center justify-end gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={openLabel}
                  onClick={() => openNativeChatVisualFile(owner, state.document.path)}
                >
                  <SquareArrowOutUpRight />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {openLabel}
              </TooltipContent>
            </Tooltip>
            <ArtifactPublishButton
              variant="ghost-muted"
              size="icon-xs"
              sourceKey={nativeChatVisualShareKey(owner, state.document.path)}
              createRequest={() => readNativeChatVisualShareRequest(owner, file)}
            />
          </div>
          <NativeChatVisualFrame
            document={state.document}
            key={stateKey}
            initialState={savedState?.key === stateKey ? savedState.value : null}
            onSaveState={(value) => setSavedState(value === null ? null : { key: stateKey, value })}
            title={label}
            themeScope={boxRef}
            heightMemoryKey={visualKey}
            onRetired={() => setRetired(true)}
            onReaderGesture={forwardGesture ?? undefined}
          />
        </>
      ) : (
        <div
          data-native-chat-visual-loading=""
          role="status"
          aria-label={t('components.native-chat.visualLoading', 'Loading visualization')}
          className="w-full animate-pulse rounded-lg bg-muted/30"
          style={{ height: placeholderHeight }}
        />
      )}
    </div>
  )
}
