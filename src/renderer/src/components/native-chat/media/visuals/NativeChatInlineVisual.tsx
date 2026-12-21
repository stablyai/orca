import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { captureLinkOpenIntent } from '@/lib/links/placement/link-open-intent'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useContext, useEffect, useRef, useState } from 'react'
import { ExternalLink, SquareArrowOutUpRight } from 'lucide-react'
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
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  resolveNativeChatVisualDisplayMode,
  type NativeChatVisualDisplayMode
} from '../../../../../../shared/native-chat/settings/native-chat-visual-display-mode'
import { NATIVE_CHAT_VISUAL_RESERVED_HEIGHT, NativeChatVisualFrame } from './NativeChatVisualFrame'
import { observeTranscriptVisibility } from '../images/native-chat-image-visibility'
import { NativeChatForwardedGestureContext } from '../../viewport/scroll/native-chat-reader-scroll-input'
import { useNativeChatPaneVisible } from '../../pane/ownership/native-chat-pane-lifetime'
import {
  peekCachedNativeChatVisual,
  readNativeChatVisualFile
} from './native-chat-visual-read-client'
import { useNativeChatVisualDocument } from './use-native-chat-visual-document'
import type { ArtifactWriteRequest } from '../../../../../../shared/artifacts/artifacts'
import type { NativeChatVisualOwner } from './native-chat-visual-owner'

export function NativeChatVisualUnavailable(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="my-2 text-xs text-chat-foreground-faint last:mb-0">
      {t('components.native-chat.visualUnavailable', 'Visualization unavailable')}
    </p>
  )
}

type OpenVisualResult = { ok: true } | { ok: false; message: string }

/** Opens the visual like any HTML file of the chat's workspace: rendered, its source a click away. */
function openNativeChatVisualFile(owner: NativeChatVisualOwner, path: string): OpenVisualResult {
  const isCurrentRequest = beginLinkOpenRequest()
  const linkIntent = captureLinkOpenIntent(useAppStore.getState(), owner.worktreeId, owner.tabId)
  const plan = openFileInBrowserTab({
    filePath: path,
    worktreeId: owner.worktreeId,
    ...(owner.tabId ? { linkContext: { linkIntent, isCurrentRequest } } : {})
  })
  if (plan.status === 'unsupported') {
    return { ok: false, message: plan.message }
  }
  return { ok: true }
}

async function openVisualCompactDestination({
  owner,
  file,
  destination,
  unavailableMessage,
  systemBrowserFailedMessage,
  browserTabFailedMessage
}: {
  owner: NativeChatVisualOwner
  file: string
  destination: 'browser-tab' | 'system-browser'
  unavailableMessage: string
  systemBrowserFailedMessage: string
  browserTabFailedMessage: string
}): Promise<string | null> {
  let docPath: string
  try {
    const outcome = await readNativeChatVisualFile({
      target: owner.target,
      sessionId: owner.sessionId,
      file
    })
    if (!outcome.ok) {
      return unavailableMessage
    }
    docPath = outcome.document.path
  } catch {
    return unavailableMessage
  }

  if (destination === 'browser-tab') {
    try {
      const opened = openNativeChatVisualFile(owner, docPath)
      return opened.ok ? null : opened.message
    } catch (error) {
      return error instanceof Error && error.message ? error.message : browserTabFailedMessage
    }
  }

  try {
    const opened = await window.api.shell.openFilePath(docPath, LOCAL_EXECUTION_HOST_ID)
    return opened ? null : systemBrowserFailedMessage
  } catch {
    return systemBrowserFailedMessage
  }
}

async function runCompactVisualOpen({
  onPendingChange,
  onError,
  ...params
}: Parameters<typeof openVisualCompactDestination>[0] & {
  onPendingChange: (pending: boolean) => void
  onError: (message: string | null) => void
}): Promise<void> {
  onPendingChange(true)
  onError(null)
  try {
    const message = await openVisualCompactDestination(params)
    onError(message)
  } finally {
    onPendingChange(false)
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

type VisualCompactOpenMode = Exclude<NativeChatVisualDisplayMode, 'inline' | 'off'>

function NativeChatVisualCompactCard({
  owner,
  file,
  label,
  mode
}: {
  owner: NativeChatVisualOwner
  file: string
  label: string
  mode: VisualCompactOpenMode
}): React.JSX.Element {
  const t = useTranslate()
  const [opening, setOpening] = useState(false)
  const [errorState, setErrorState] = useState<{
    mode: VisualCompactOpenMode
    file: string
    message: string
  } | null>(null)
  const errorMessage =
    errorState?.mode === mode && errorState.file === file ? errorState.message : null
  const isWebClient = isWebClientLocation()
  const isLocalHost = owner.target.kind === 'local'
  const canOpenSystemBrowser = mode === 'system-browser' && isLocalHost && !isWebClient
  const offerBrowserTabFallback = mode === 'system-browser' && !isLocalHost && !isWebClient

  const startOpen = (destination: 'browser-tab' | 'system-browser'): void => {
    if (opening) {
      return
    }
    void runCompactVisualOpen({
      owner,
      file,
      destination,
      unavailableMessage: t(
        'components.native-chat.visualUnavailable',
        'Visualization unavailable'
      ),
      systemBrowserFailedMessage: t(
        'components.native-chat.visualSystemBrowserFailed',
        'Could not open visual in system browser'
      ),
      browserTabFailedMessage: t(
        'components.native-chat.visualBrowserTabFailed',
        'Could not open visual in browser tab'
      ),
      onPendingChange: setOpening,
      onError: (message) => {
        setErrorState(message ? { mode, file, message } : null)
      }
    })
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-border/70 bg-card/40 shadow-xs last:mb-0">
      <div className="flex min-h-10 flex-wrap items-center gap-2 bg-muted/30 px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate text-xs font-medium text-foreground">{label}</span>
          <span className="shrink-0 text-2xs text-muted-foreground">
            {t('components.native-chat.visualHtmlLabel', 'HTML visual')}
          </span>
        </div>
        {mode === 'browser-tab' || offerBrowserTabFallback ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={opening}
            onClick={() => void startOpen('browser-tab')}
          >
            <SquareArrowOutUpRight className="size-3.5" />
            {t('components.native-chat.visualOpenInBrowserTab', 'Open in browser tab')}
          </Button>
        ) : canOpenSystemBrowser ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={opening}
            onClick={() => void startOpen('system-browser')}
          >
            <ExternalLink className="size-3.5" />
            {t('components.native-chat.visualOpenInSystemBrowser', 'Open in system browser')}
          </Button>
        ) : null}
      </div>
      {mode === 'system-browser' && !canOpenSystemBrowser ? (
        <p className="border-t border-border/50 px-3 py-1.5 text-xs text-muted-foreground">
          {isWebClient
            ? t(
                'components.native-chat.visualSystemBrowserUnavailableWeb',
                'Opening in system browser is unavailable in the web client.'
              )
            : t(
                'components.native-chat.visualSystemBrowserLocalOnly',
                'System browser opening is only available for local chats.'
              )}
        </p>
      ) : null}
      {errorMessage ? (
        <p role="alert" className="border-t border-border/50 px-3 py-1.5 text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}
    </div>
  )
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
  const displayMode = useAppStoreKey('settings', resolveNativeChatVisualDisplayMode)
  const shouldLoadInline = displayMode === 'inline'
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
  const forwardGesture = useContext(NativeChatForwardedGestureContext)
  const state = useNativeChatVisualDocument(
    { target: owner.target, sessionId: owner.sessionId, file },
    shouldLoadInline && near && isVisible
  )

  useEffect(() => {
    if (!shouldLoadInline) {
      return
    }
    const element = boxRef.current
    if (!element || near) {
      return
    }
    return observeTranscriptVisibility(element, (visible) => {
      if (visible) {
        setNear(true)
      }
    })
  }, [near, shouldLoadInline])

  const label = title ?? file

  if (displayMode === 'off') {
    return (
      <div className="my-2 flex items-center gap-2 rounded-lg border border-border/50 bg-muted/20 px-3 py-2 text-xs text-chat-foreground-faint last:mb-0">
        <span className="truncate font-medium">{label}</span>
        <span aria-hidden="true">·</span>
        <span className="shrink-0">
          {t('components.native-chat.visualsTurnedOff', 'Inline visuals are turned off')}
        </span>
      </div>
    )
  }

  if (displayMode === 'browser-tab' || displayMode === 'system-browser') {
    return (
      <NativeChatVisualCompactCard owner={owner} file={file} label={label} mode={displayMode} />
    )
  }

  if (retired || state.status === 'unavailable') {
    return <NativeChatVisualUnavailable />
  }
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
                  onClick={() => {
                    const opened = openNativeChatVisualFile(owner, state.document.path)
                    if (!opened.ok) {
                      toast.error(opened.message)
                    }
                  }}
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
          <NativeChatVisualFrame
            document={state.document}
            title={label}
            themeScope={boxRef}
            onRetired={() => setRetired(true)}
            onReaderGesture={forwardGesture ?? undefined}
          />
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
