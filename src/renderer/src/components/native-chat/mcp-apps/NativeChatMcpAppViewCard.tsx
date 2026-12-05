import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { AppWindow, Maximize2, Minimize2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { McpAppDisplayMode } from '../../../../../shared/mcp-apps/mcp-app-protocol'
import type { NativeChatMcpApp } from '../../../../../shared/mcp-apps/mcp-app-tool-ui'
import type { AgentSessionMcpAppViewCallError } from '../../../../../shared/mcp-apps/mcp-app-view-record'
import { observeTranscriptVisibility } from '../media/images/native-chat-image-visibility'
import type { NativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { useNativeChatPaneVisible } from '../pane/ownership/native-chat-pane-lifetime'
import { NativeChatForwardedGestureContext } from '../viewport/scroll/native-chat-reader-scroll-input'
import { NativeChatTranscriptScrollContext } from '../viewport/scroll/native-chat-transcript-scroll-context'
import { holdNativeChatMcpAppViewRow } from './native-chat-mcp-app-lifted-views'
import {
  dropNativeChatMcpAppModelContext,
  useNativeChatMcpAppModelContextPending
} from './native-chat-mcp-app-model-context'
import { NATIVE_CHAT_MCP_APP_VIEW_RESERVED_HEIGHT } from './native-chat-mcp-app-view-host'
import {
  hasKeptNativeChatMcpAppView,
  nativeChatMcpAppViewKey
} from './native-chat-mcp-app-view-read-client'
import {
  isRetryableNativeChatMcpAppViewFailure,
  nativeChatMcpAppViewCallFailureText,
  nativeChatMcpAppViewFailureText
} from './native-chat-mcp-app-view-text'
import { NativeChatMcpAppViewFrame } from './NativeChatMcpAppViewFrame'
import { useNativeChatMcpAppLiftedBox } from './use-native-chat-mcp-app-lifted-box'
import { useNativeChatMcpAppView } from './use-native-chat-mcp-app-view'
import { useNativeChatMcpAppViewHandlers } from './use-native-chat-mcp-app-view-handlers'

/** The bar a lifted view wears above its frame, which the frame's own height leaves out. */
const LIFTED_BAR_HEIGHT = 33
const ROW_HOLD_AFTER_RETURN_MS = 1_000
const BORDER_WIDTH = 1
const INLINE_CONTAINER = {}
const KEPT_HEIGHTS = 64
// A card drawn again (its row left the window and came back) opens at the height it had.
const keptHeights = new Map<string, number>()

function keepHeight(key: string, height: number): void {
  keptHeights.delete(key)
  keptHeights.set(key, height)
  while (keptHeights.size > KEPT_HEIGHTS) {
    const oldest = keptHeights.keys().next().value
    if (oldest === undefined) {
      break
    }
    keptHeights.delete(oldest)
  }
}

/** One tool call's MCP App view: its frame under the run's header, with what the host says about it. */
export function NativeChatMcpAppViewCard({
  owner,
  callId,
  app,
  ended
}: {
  owner: NativeChatVisualOwner
  callId: string
  app: NativeChatMcpApp
  /** The tool call is over, so its result is in the host's record (or will never be). */
  ended: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const identity = { target: owner.target, sessionId: owner.sessionId, callId }
  const viewKey = nativeChatMcpAppViewKey(identity)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const isVisible = useNativeChatPaneVisible()
  const forwardGesture = useContext(NativeChatForwardedGestureContext)
  const [near, setNear] = useState(() => hasKeptNativeChatMcpAppView(identity))
  const [mode, setMode] = useState<McpAppDisplayMode>('inline')
  const [viewModes, setViewModes] = useState<readonly McpAppDisplayMode[] | null>(null)
  const [height, setHeight] = useState(
    () => keptHeights.get(viewKey) ?? NATIVE_CHAT_MCP_APP_VIEW_RESERVED_HEIGHT
  )
  const [callFailure, setCallFailure] = useState<AgentSessionMcpAppViewCallError | null>(null)
  const contextPending = useNativeChatMcpAppModelContextPending(owner.sessionId, callId)
  const { state, retry } = useNativeChatMcpAppView(identity, near && isVisible, ended)
  const liftedBox = useNativeChatMcpAppLiftedBox(boxRef, mode)
  const lifted = mode !== 'inline'
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const showIn = useCallback(
    (next: McpAppDisplayMode) => {
      if (next === 'inline') {
        // A view that returns to its card brings the reader to it: the card may be far away by now.
        transcriptScroll?.readerLeavesEnd()
        boxRef.current?.scrollIntoView({ block: 'nearest' })
      }
      setMode(next)
    },
    [transcriptScroll]
  )
  const handlers = useNativeChatMcpAppViewHandlers({
    owner,
    callId,
    app,
    onCallOutcome: setCallFailure,
    onDisplayMode: showIn
  })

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

  // The frame lives in this row, so the row stays drawn while its view is lifted out of it.
  useEffect(() => {
    const element = boxRef.current
    if (!lifted || !element) {
      return
    }
    const release = holdNativeChatMcpAppViewRow(viewKey, element)
    // Let go a moment after the view is back in its card: the transcript is still moving to it.
    return () => void setTimeout(release, ROW_HOLD_AFTER_RETURN_MS)
  }, [lifted, viewKey])

  useEffect(() => {
    if (mode !== 'fullscreen') {
      return
    }
    // Reaches here only while focus is outside the view's frame, which keeps its own keys.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        showIn('inline')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode, showIn])

  const onInlineHeight = useCallback(
    (next: number) => {
      keepHeight(viewKey, next)
      setHeight(next)
    },
    [viewKey]
  )

  const view = state.status === 'ready' ? state.view : null
  const title = view?.toolDefinition?.title ?? app.tool
  const canEnlarge = view !== null && viewModes?.includes('fullscreen') === true
  const enlargeLabel = t('components.native-chat.mcpApp.enlarge', 'Enlarge')
  const inlineLabel = t('components.native-chat.mcpApp.backToChat', 'Back to the chat')
  const dropContextLabel = t(
    'components.native-chat.mcpApp.dropContext',
    'Remove the context attached to your next message'
  )

  return (
    <div
      ref={boxRef}
      className="group/mcp-app mt-1.5"
      data-native-chat-mcp-app-view={app.tool}
      data-display-mode={mode}
    >
      <div className="flex min-h-6 items-center gap-1.5 pb-1 text-xs text-chat-foreground-faint">
        <AppWindow aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">
          {title} · {app.server}
        </span>
        <span className="flex-1" />
        {contextPending !== null ? (
          <span
            data-native-chat-mcp-app-context
            // What will ride on the next message, for the person to read before sending.
            title={contextPending}
            className="flex shrink-0 items-center gap-0.5 rounded-md bg-muted/60 py-0.5 pr-0.5 pl-1.5"
          >
            {t('components.native-chat.mcpApp.contextAttached', 'Context attached')}
            <Button
              variant="ghost"
              size="icon-xs"
              className="size-4"
              aria-label={dropContextLabel}
              title={dropContextLabel}
              onClick={() => dropNativeChatMcpAppModelContext(owner.sessionId, callId)}
            >
              <X />
            </Button>
          </span>
        ) : null}
        {canEnlarge && !lifted ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={enlargeLabel}
                onClick={() => showIn('fullscreen')}
              >
                <Maximize2 />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {enlargeLabel}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {state.status === 'failed' ? (
        <p role="status" className="flex items-center gap-2 text-xs text-chat-foreground-faint">
          {nativeChatMcpAppViewFailureText(state.reason)}
          {isRetryableNativeChatMcpAppViewFailure(state.reason) ? (
            <Button variant="outline" size="xs" onClick={retry}>
              {t('components.native-chat.mcpApp.retry', 'Try again')}
            </Button>
          ) : null}
        </p>
      ) : view === null ? (
        <div
          role="status"
          aria-label={t('components.native-chat.mcpApp.loading', 'Loading the view')}
          className="w-full rounded-md bg-muted/30"
          style={{ height }}
        />
      ) : (
        // The slot keeps the card's height in the transcript while its view is lifted out of it;
        // a border is drawn around the view's own height, never out of it.
        <div
          className="relative w-full"
          style={{ height: view.prefersBorder === false ? height : height + 2 * BORDER_WIDTH }}
        >
          {lifted ? (
            <p className="absolute inset-0 flex items-center justify-center rounded-md bg-muted/30 text-xs text-chat-foreground-faint">
              {mode === 'fullscreen'
                ? t('components.native-chat.mcpApp.shownEnlarged', 'Shown enlarged')
                : t('components.native-chat.mcpApp.shownFloating', 'Shown in a floating window')}
            </p>
          ) : null}
          <div
            data-native-chat-mcp-app-view-box
            className={cn(
              'flex flex-col overflow-hidden',
              lifted
                ? 'fixed z-30 rounded-md border border-border bg-chat-canvas shadow-floating'
                : 'size-full',
              !lifted && view.prefersBorder !== false && 'rounded-md border border-border'
            )}
            style={liftedBox ?? undefined}
          >
            {lifted ? (
              <div
                className="flex shrink-0 items-center gap-1.5 border-b border-border px-2 text-xs text-chat-foreground-faint"
                style={{ height: LIFTED_BAR_HEIGHT }}
              >
                <span className="min-w-0 flex-1 truncate">
                  {title} · {app.server}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={inlineLabel}
                  title={inlineLabel}
                  onClick={() => showIn('inline')}
                >
                  <Minimize2 />
                </Button>
              </div>
            ) : null}
            <div className="min-h-0 flex-1">
              <NativeChatMcpAppViewFrame
                view={view}
                settled={state.status === 'ready' && state.settled}
                title={title}
                themeScope={boxRef}
                displayMode={mode}
                container={
                  liftedBox
                    ? { width: liftedBox.width, height: liftedBox.height - LIFTED_BAR_HEIGHT }
                    : INLINE_CONTAINER
                }
                handlers={handlers}
                onInlineHeight={onInlineHeight}
                onReady={setViewModes}
                onReaderGesture={forwardGesture ?? undefined}
              />
            </div>
          </div>
        </div>
      )}
      {callFailure ? (
        <p role="status" className="pt-1 text-xs text-chat-foreground-faint">
          {nativeChatMcpAppViewCallFailureText(callFailure)}
        </p>
      ) : null}
    </div>
  )
}
