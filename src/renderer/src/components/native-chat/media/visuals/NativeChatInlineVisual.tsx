import { useAppStore } from '@/store/index'
import { captureLinkOpenIntent } from '@/lib/links/placement/link-open-intent'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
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
import { NATIVE_CHAT_VISUAL_RESERVED_HEIGHT, NativeChatVisualFrame } from './NativeChatVisualFrame'
import { observeTranscriptVisibility } from '../images/native-chat-image-visibility'
import { NativeChatForwardedGestureContext } from '../../viewport/scroll/native-chat-reader-scroll-input'
import { useNativeChatPaneVisible } from '../../pane/ownership/native-chat-pane-lifetime'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'
import { nativeChatPrimaryComposer } from '@/store/native-chat/mounted-composers/native-chat-composer-destination'
import {
  peekCachedNativeChatVisual,
  readNativeChatVisualFile
} from './native-chat-visual-read-client'
import { useNativeChatVisualDocument } from './use-native-chat-visual-document'
import type { ArtifactWriteRequest } from '../../../../../../shared/artifacts/artifacts'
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
  const request: ArtifactWriteRequest = {
    sourceKey: nativeChatVisualShareKey(owner, outcome.document.path),
    content: outcome.document.html,
    contentType: 'text/html',
    fileName: basename(outcome.document.path)
  }
  return withSharedVisualImages(request, { target, path: outcome.document.path, sessionId })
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
  const [near, setNear] = useState(
    () =>
      peekCachedNativeChatVisual({
        target: owner.target,
        sessionId: owner.sessionId,
        file
      }) !== null
  )
  const [retired, setRetired] = useState(false)
  // Share's popover is portalled, so hover and focus-within can't keep the toolbar shown.
  const [shareOpen, setShareOpen] = useState(false)
  const isVisible = useNativeChatPaneVisible()
  const inSubagentSheet = useContext(NativeChatInSubagentSheet)
  const forwardGesture = useContext(NativeChatForwardedGestureContext)
  const handleDraftPrompt = useCallback((prompt: string) => {
    const root = boxRef.current?.closest<HTMLElement>('[data-native-chat-root]') ?? null
    const composer = nativeChatPrimaryComposer(root)
    if (!composer?.handle.acceptsText()) {
      return
    }
    composer.handle.appendText(prompt, { glow: true })
    composer.handle.focus({ caretAtEnd: true })
  }, [])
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
  const label = title ?? file
  const openLabel = t('components.native-chat.visualOpenInNewTab', 'Open in new tab')

  return (
    <div
      ref={boxRef}
      className="group/visual my-3 overflow-hidden rounded-xl border border-border/70 bg-card/40 shadow-xs last:mb-0"
    >
      {state.status === 'ready' && near && isVisible ? (
        <>
          {/* Above the frame, not over it: the page owns every pixel of its box. */}
          <div
            data-share-open={shareOpen}
            className="flex h-9 items-center gap-2 border-b border-border/60 bg-muted/30 pr-1.5 pl-3"
          >
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
              {label}
            </span>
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
              open={shareOpen}
              onOpenChange={setShareOpen}
            />
          </div>
          {/* Pages carry no side padding; this keeps them off the border, in the page's own color. */}
          <div className="bg-chat-canvas p-3">
            <NativeChatVisualFrame
              document={state.document}
              title={label}
              themeScope={boxRef}
              onRetired={() => setRetired(true)}
              onReaderGesture={forwardGesture ?? undefined}
              onDraftPrompt={inSubagentSheet ? undefined : handleDraftPrompt}
            />
          </div>
        </>
      ) : (
        <div
          role="status"
          aria-label={t('components.native-chat.visualLoading', 'Loading visualization')}
          className="w-full animate-pulse bg-muted/30"
          style={{ height: NATIVE_CHAT_VISUAL_RESERVED_HEIGHT }}
        />
      )}
    </div>
  )
}
