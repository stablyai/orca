import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject
} from 'react'
import { flushSync } from 'react-dom'
import { Minimize2 } from 'lucide-react'
import { hasCustomTitleBar, hasMacTrafficLights } from '@/app-shell/chrome/app-window-chrome'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { cn } from '@/lib/class-names'
import { buildMcpAppDocument } from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app-document'
import {
  MCP_APP_FRAME_NAME_PREFIX,
  type McpAppSnapshot,
  type NativeChatMcpAppRef
} from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { useNativeChatVisualTheme } from '../media/visuals/use-native-chat-visual-theme'
import { useWebviewDragPassthroughActive } from '../../browser-pane/host-guest/drag/use-webview-drag-passthrough-active'
import { useNativeChatPaneVisible } from '../pane/ownership/native-chat-pane-lifetime'
import { attachMcpAppDocumentLink } from './mcp-app-document-link'
import { askWithPromptSignal } from './mcp-app-prompt-signal'
import { createMcpAppHost, type McpAppHost, type McpAppHostContext } from './mcp-app-host'
import { mcpAppStyleVariables } from './mcp-app-style-variables'
import { callMcpAppTool, readMcpAppResource, type McpAppRow } from './mcp-app-requests'
import { createMcpAppToolConfirmationGate } from './mcp-app-tool-confirmation'
import { createMcpAppFrameExtras, MCP_APP_FULLSCREEN_SUPPORTED } from './mcp-app-frame-extras'
import type { McpAppDisplayMode } from './mcp-app-host-extras'
import { NativeChatMcpAppChatContext } from './native-chat-mcp-app-chat'

export const MCP_APP_RESERVED_HEIGHT = 320
const MIN_HEIGHT = 80
const MAX_HEIGHT = 2000

const clampHeight = (height: number): number =>
  Number.isFinite(height)
    ? Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height)))
    : MCP_APP_RESERVED_HEIGHT

function newProof(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

type Stopped = 'closed' | 'navigated' | 'missing'

const retiredFrames = new WeakSet<HTMLIFrameElement>()

/** One app in a sandboxed, opaque-origin frame; its bridge lives as long as its first document. */
export function NativeChatMcpAppFrame({
  row,
  app,
  snapshot,
  appVersion,
  themeScope,
  onRetired,
  onReopen
}: {
  row: McpAppRow
  app: NativeChatMcpAppRef
  snapshot: McpAppSnapshot
  appVersion: string
  themeScope: RefObject<Element | null>
  /** Once its document has wrapped up, after the chat hid or the frame went; a new one shows next. */
  onRetired: () => void
  /** Mounts a fresh frame, which runs a new document. */
  onReopen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirmDialog = useContext(ConfirmationDialogContext)
  const chat = useContext(NativeChatMcpAppChatContext)
  const windowFullScreen = useAppStoreKey('isFullScreen')
  const theme = useNativeChatVisualTheme(themeScope)
  const dragPassthrough = useWebviewDragPassthroughActive()
  const boxRef = useRef<HTMLDivElement | null>(null)
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const hostRef = useRef<McpAppHost | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [height, setHeight] = useState(MCP_APP_RESERVED_HEIGHT)
  const [stopped, setStopped] = useState<Stopped | null>(null)
  const [displayMode, setDisplayMode] = useState<McpAppDisplayMode>('inline')
  const fullscreen = displayMode === 'fullscreen'
  const paneVisible = useNativeChatPaneVisible()
  // The host reads these live, so the app's session survives theme and size changes.
  const current = {
    theme,
    size,
    row,
    app,
    snapshot,
    appVersion,
    confirmDialog,
    t,
    chat,
    displayMode,
    onRetired
  }
  const live = useRef(current)
  useLayoutEffect(() => {
    live.current = current
  })
  // An answer the chat waits on would sit under the full-screen app, as would another chat.
  if (fullscreen && (chat?.awaitingUser || !paneVisible)) {
    setDisplayMode('inline')
  }

  // Built once per mount: the first theme paints, later ones arrive as context changes.
  const [built] = useState(() => {
    const proof = newProof()
    return {
      proof,
      srcDoc: buildMcpAppDocument({
        html: snapshot.html,
        csp: snapshot.csp,
        colorScheme: theme.colorScheme,
        proof
      })
    }
  })

  useEffect(() => {
    const box = boxRef.current
    if (!box) {
      return
    }
    // Full screen follows the window, whose height can change alone.
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        const { width, height } = entry.contentRect
        setSize({ width: Math.round(width), height: Math.round(height) })
      }
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [stopped])

  // The box joins the top layer for full screen, so the frame keeps its parent and never reloads.
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box || !MCP_APP_FULLSCREEN_SUPPORTED) {
      return
    }
    if (fullscreen !== box.matches(':popover-open')) {
      if (fullscreen) {
        box.showPopover()
      } else {
        box.hidePopover()
      }
    }
  }, [fullscreen])

  // Attached at commit, before the frame's document can post its handshake.
  const attachFrame = useCallback(
    (frame: HTMLIFrameElement | null): (() => void) | undefined => {
      if (!frame) {
        return
      }
      // A hidden chat detaches its frames; a document that wrapped up is never driven again.
      if (retiredFrames.has(frame)) {
        live.current.onRetired()
        return
      }
      frameRef.current = frame
      const { row, snapshot, appVersion } = live.current
      const hostContext = (): McpAppHostContext => ({
        theme: live.current.theme.colorScheme,
        styles: { variables: mcpAppStyleVariables(live.current.theme.tokens) },
        displayMode: live.current.displayMode,
        availableDisplayModes: MCP_APP_FULLSCREEN_SUPPORTED ? ['inline', 'fullscreen'] : ['inline'],
        containerDimensions:
          live.current.displayMode === 'fullscreen'
            ? { width: frame.clientWidth, height: frame.clientHeight }
            : { width: live.current.size.width, maxHeight: MAX_HEIGHT },
        platform: isWebClientLocation() ? 'web' : 'desktop',
        locale: navigator.language,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        userAgent: `orca/${appVersion}`,
        deviceCapabilities: {
          touch: window.matchMedia('(pointer: coarse)').matches,
          hover: window.matchMedia('(hover: hover)').matches
        },
        ...(snapshot.tool ? { toolInfo: { tool: snapshot.tool } } : {})
      })
      const link = attachMcpAppDocumentLink(
        frame,
        built.proof,
        (data) => host.receive(data),
        (reason) => {
          hostRef.current = null
          host.dispose()
          setStopped(reason)
        },
        (at) => toolConfirmation.noteUserInteraction(at)
      )
      // A prompt still showing when the frame goes is withdrawn.
      const prompts = new AbortController()
      // The prompt shows over the chat, so the app steps out of full screen first.
      const confirm = (
        options: Parameters<NonNullable<typeof confirmDialog>>[0],
        requestSignal?: AbortSignal
      ): Promise<boolean> => {
        if (prompts.signal.aborted || requestSignal?.aborted) {
          return Promise.resolve(false)
        }
        flushSync(() => setDisplayMode('inline'))
        const ask = live.current.confirmDialog
        if (!ask) {
          return Promise.resolve(false)
        }
        const combined = requestSignal
          ? AbortSignal.any([prompts.signal, requestSignal])
          : prompts.signal
        return askWithPromptSignal(combined, (signal) => ask({ ...options, signal }))
      }
      const confirmTool = async (
        tool: string,
        args: Record<string, unknown>,
        requestSignal?: AbortSignal
      ): Promise<boolean> => {
        const { t } = live.current
        return confirm(
          {
            title: t(
              'components.native-chat.mcpApp.confirmTitle',
              'Let the {{server}} app run {{tool}}?',
              { server: live.current.app.server, tool }
            ),
            subtitle: t(
              'components.native-chat.mcpApp.confirmSubtitle',
              "Your agent doesn't ask before running tools an app calls."
            ),
            // Every argument the call sends stays readable, a long one scrolling in place.
            description: JSON.stringify(args, null, 2),
            descriptionClassName:
              'max-h-48 overflow-y-auto whitespace-pre-wrap break-all font-mono text-xs',
            confirmLabel: t('components.native-chat.mcpApp.confirmRun', 'Run'),
            surface: 'security'
          },
          requestSignal
        )
      }
      const toolConfirmation = createMcpAppToolConfirmationGate({
        frameSignal: prompts.signal,
        ask: async (tool, args, signal) => {
          if (!live.current.confirmDialog || signal?.aborted) {
            return 'aborted'
          }
          const approved = await confirmTool(tool, args, signal)
          return signal?.aborted ? 'aborted' : approved ? 'approved' : 'declined'
        }
      })
      const host = createMcpAppHost({
        appVersion,
        csp: snapshot.csp,
        post: link.post,
        hostContext,
        callTool: (name, args, signal) =>
          callMcpAppTool(row, name, args, (tool) => toolConfirmation.confirm(tool, args, signal)),
        readResource: (uri) => readMcpAppResource(row, uri),
        openLink: async (url) => {
          // A click in the app, not a page that opens links as it loads.
          if (document.activeElement !== frame || navigator.userActivation?.isActive !== true) {
            throw new Error('Links open only from a click in the app.')
          }
          // The app's server is no workspace's host; the link always leaves Orca for the browser.
          openOwnedHttpLink(url, { sourceOwner: { kind: 'local' }, forceSystemBrowser: true })
        },
        // Full screen fills the window; the inline height waits for the app's return.
        onSizeChanged: (reported) => {
          if (live.current.displayMode === 'inline') {
            setHeight(clampHeight(reported))
          }
        },
        extras: createMcpAppFrameExtras({
          frame,
          row,
          app: () => live.current.app,
          chat: () => live.current.chat,
          confirm,
          t: () => live.current.t,
          displayMode: () => live.current.displayMode,
          setDisplayMode: (mode) => flushSync(() => setDisplayMode(mode)),
          isCurrent: () => hostRef.current === host
        }),
        onRequestTeardown: () => {
          if (live.current.displayMode === 'fullscreen') {
            setDisplayMode('inline')
            return
          }
          void host.teardown().then(() => {
            if (hostRef.current === host) {
              hostRef.current = null
              setStopped('closed')
            }
          })
        }
      })
      hostRef.current = host
      host.setToolCall({ input: snapshot.input, result: snapshot.result })
      return () => {
        prompts.abort()
        frameRef.current = null
        // A stopped or closed app already wrapped up, and its banner stays.
        const running = hostRef.current === host
        hostRef.current = null
        // Not yet bound (StrictMode's second attach comes before the document loads): nothing to wrap up.
        if (!running || !link.connected()) {
          host.dispose()
          link.dispose()
          // Hidden before its handshake, this document can't bind again; StrictMode reattaches at once.
          if (running) {
            queueMicrotask(() => {
              if (frameRef.current !== frame) {
                live.current.onRetired()
              }
            })
          }
          return
        }
        // Hidden or gone, the frame keeps its link until the app answers its teardown or times out.
        retiredFrames.add(frame)
        void host.teardown().then(() => {
          host.dispose()
          link.dispose()
          live.current.onRetired()
        })
      }
    },
    [built]
  )

  useEffect(() => {
    hostRef.current?.updateHostContext()
  }, [theme, size, displayMode])

  if (stopped) {
    const words =
      stopped === 'closed'
        ? t('components.native-chat.mcpApp.closed', 'The {{server}} app was closed', {
            server: app.server
          })
        : t('components.native-chat.mcpApp.stopped', 'The {{server}} app stopped', {
            server: app.server
          })
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-xs text-chat-foreground-faint">
        <span>{words}</span>
        <Button size="xs" variant="ghost" onClick={onReopen}>
          {t('components.native-chat.mcpApp.show', 'Show app')}
        </Button>
      </div>
    )
  }

  const reserveMacTrafficLights = hasMacTrafficLights && !windowFullScreen
  const exitLabel = t('components.native-chat.mcpApp.exitFullscreen', 'Exit full screen')
  return (
    <div
      // Holds the inline height while the app is full screen, so the transcript doesn't jump.
      // Content-box keeps the frame at the height the app reported.
      className={cn(
        'w-full overflow-hidden',
        app.prefersBorder === true && 'box-content rounded-lg border border-border'
      )}
      style={{ height }}
    >
      <div
        ref={boxRef}
        {...(MCP_APP_FULLSCREEN_SUPPORTED
          ? {
              popover: 'auto' as const,
              // Escape and a press outside close the popover without React.
              onToggle: (event: React.ToggleEvent<HTMLDivElement>) => {
                if (event.newState === 'closed') {
                  setDisplayMode('inline')
                }
              }
            }
          : {})}
        className={cn(
          'size-full overflow-hidden',
          fullscreen
            ? 'fixed inset-0 m-0 flex h-dvh max-h-none w-dvw max-w-none flex-col border-0 bg-background p-0'
            : 'static! block! m-0 border-0 bg-transparent p-0 text-inherit'
        )}
      >
        {fullscreen ? (
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-3 text-sm">
            {reserveMacTrafficLights ? (
              <div className="titlebar-traffic-light-pad" aria-hidden />
            ) : null}
            <span className="min-w-0 flex-1 truncate text-foreground">{app.server}</span>
            <Button
              aria-label={exitLabel}
              title={exitLabel}
              size="icon-sm"
              variant="ghost"
              onClick={() => setDisplayMode('inline')}
            >
              <Minimize2 className="size-4" />
            </Button>
            {hasCustomTitleBar ? (
              <div className="window-controls-titlebar-spacer" aria-hidden />
            ) : null}
          </div>
        ) : null}
        <iframe
          ref={attachFrame}
          name={`${MCP_APP_FRAME_NAME_PREFIX}${built.proof}`}
          title={t('components.native-chat.mcpApp.title', '{{server}} app', { server: app.server })}
          srcDoc={built.srcDoc}
          // Never allow-same-origin: the opaque origin keeps the app away from Orca's own.
          sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer"
          className={cn(
            'block w-full border-0 bg-transparent',
            fullscreen ? 'min-h-0 flex-1' : 'h-full'
          )}
          style={{
            colorScheme: theme.colorScheme,
            pointerEvents: dragPassthrough ? 'none' : undefined
          }}
        />
      </div>
    </div>
  )
}
