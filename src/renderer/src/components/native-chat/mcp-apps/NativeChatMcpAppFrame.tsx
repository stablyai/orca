import { trackMcpAppScroll } from './mcp-app-wheel'
import { McpAppPresentation } from './McpAppPresentation'
import { NativeChatForwardedGestureContext } from '../viewport/scroll/native-chat-reader-scroll-input'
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
import { Button } from '@/components/ui/button'
import {
  ConfirmationDialogContext,
  ConfirmationDialogOpenContext
} from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import {
  openSystemHttpLinkReportingOutcome,
  resolveLocalhostHttpLinkDisplayUrl
} from '@/lib/browser/navigation/http-link-routing'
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
  onCollapse,
  onContextChanged,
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
  onCollapse: () => void
  onContextChanged: () => void
  onReopen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirmDialog = useContext(ConfirmationDialogContext)
  const confirming = useContext(ConfirmationDialogOpenContext)
  const chat = useContext(NativeChatMcpAppChatContext)
  const theme = useNativeChatVisualTheme(themeScope)
  const dragPassthrough = useWebviewDragPassthroughActive()
  const boxRef = useRef<HTMLDivElement | null>(null)
  const hostRef = useRef<McpAppHost | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [height, setHeight] = useState(MCP_APP_RESERVED_HEIGHT)
  const [stopped, setStopped] = useState<Stopped | null>(null)
  const [displayMode, setDisplayMode] = useState<McpAppDisplayMode>('inline')
  const forwardGesture = useContext(NativeChatForwardedGestureContext)
  const lifted = displayMode !== 'inline'
  const paneVisible = useNativeChatPaneVisible()
  // The host reads these live, so the app's session survives theme and size changes.
  const current = {
    theme,
    forwardGesture,
    size,
    row,
    app,
    snapshot,
    appVersion,
    confirmDialog,
    t,
    chat,
    displayMode,
    onRetired,
    onContextChanged
  }
  const live = useRef(current)
  useLayoutEffect(() => {
    live.current = current
  })
  // An answer the chat waits on would sit under the full-screen app, as would another chat.
  if (lifted && (stopped || chat?.awaitingUser || !paneVisible)) {
    setDisplayMode('inline')
  }

  // Built once per mount: the first theme paints, later ones arrive as context changes.
  const [built] = useState(() => {
    const proof = newProof()
    return {
      frameId: newProof(),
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
      const { row, snapshot, appVersion } = live.current
      const hostContext = (): McpAppHostContext => ({
        theme: live.current.theme.colorScheme,
        styles: { variables: mcpAppStyleVariables(live.current.theme.tokens) },
        displayMode: live.current.displayMode,
        availableDisplayModes: MCP_APP_FULLSCREEN_SUPPORTED
          ? ['inline', 'fullscreen', 'pip']
          : ['inline'],
        containerDimensions:
          live.current.displayMode !== 'inline'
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
      const scroll = trackMcpAppScroll(frame, (deltaY) => {
        if (hostRef.current === host && live.current.displayMode === 'inline') {
          live.current.forwardGesture?.({ kind: 'wheel', deltaY, zoom: false })
        }
      })
      const openLink = async (url: string): Promise<void> => {
        const canOpen = () =>
          hostRef.current === host &&
          document.activeElement === frame &&
          navigator.userActivation?.isActive === true
        if (!canOpen()) {
          throw new Error('Links open only from a click in the app.')
        }
        const labeled = await resolveLocalhostHttpLinkDisplayUrl(url, { kind: 'local' })
        if (!canOpen() || !(await openSystemHttpLinkReportingOutcome(labeled ?? url))) {
          throw new Error('The link could not be opened.')
        }
      }
      const link = attachMcpAppDocumentLink(
        frame,
        built.proof,
        (data, trackOpen) => {
          if (
            typeof data === 'object' &&
            data &&
            'reader' in data &&
            'proof' in data &&
            data.proof === built.proof
          ) {
            if (data.reader === 'escape') {
              setDisplayMode('inline')
            } else if (
              typeof data.reader === 'string' &&
              /^https?:\/\//i.test(data.reader) &&
              document.activeElement === frame &&
              navigator.userActivation?.isActive === true
            ) {
              // The system opener already reports launch failures.
              void openLink(data.reader).catch(() => {})
            } else if (
              typeof data.reader === 'number' &&
              Number.isFinite(data.reader) &&
              'at' in data &&
              typeof data.at === 'number' &&
              Number.isFinite(data.at) &&
              live.current.displayMode === 'inline'
            ) {
              if ('touch' in data && data.touch === true) {
                live.current.forwardGesture?.({ kind: 'touch-drag' })
              } else {
                scroll.report(data.reader, data.at, 'edge' in data && data.edge === true)
              }
            }
            return
          }
          host.receive(data, trackOpen)
        },
        (reason) => {
          scroll.dispose()
          hostRef.current = null
          host.dispose()
          setStopped(reason)
        }
      )
      // A prompt still showing when the frame goes is withdrawn.
      const prompts = new AbortController()
      const confirm = (
        options: Parameters<NonNullable<typeof confirmDialog>>[0],
        requestSignal?: AbortSignal
      ): Promise<boolean> => {
        if (prompts.signal.aborted || requestSignal?.aborted) {
          return Promise.resolve(false)
        }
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
      const host = createMcpAppHost({
        appVersion,
        csp: snapshot.csp,
        post: link.post,
        hostContext,
        callTool: (name, args, signal) =>
          callMcpAppTool(row, name, args, (tool) => confirmTool(tool, args, signal)),
        readResource: (uri) => readMcpAppResource(row, uri),
        readOnly: snapshot.requiresHostUpgrade,
        openLink,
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
          contextChanged: () => live.current.onContextChanged(),
          isCurrent: () => hostRef.current === host
        }),
        onRequestTeardown: () => {
          if (live.current.displayMode !== 'inline') {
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
      host.setToolCall(snapshot)
      return () => {
        scroll.dispose()
        prompts.abort()
        // A stopped or closed app already wrapped up, and its banner stays.
        const running = hostRef.current === host
        hostRef.current = null
        // Not yet bound (StrictMode's second attach comes before the document loads): nothing to wrap up.
        if (!running || !link.connected()) {
          host.dispose()
          link.dispose()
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
    hostRef.current?.setToolCall(snapshot)
  }, [snapshot])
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

  return (
    <McpAppPresentation
      app={app}
      notice={
        snapshot.requiresHostUpgrade
          ? t(
              'components.native-chat.mcpApp.readOnly',
              'Update the Orca host to use tools, linked resources and app context.'
            )
          : undefined
      }
      height={height}
      displayMode={displayMode}
      confirming={confirming}
      setDisplayMode={setDisplayMode}
      boxRef={boxRef}
      themeScope={themeScope}
      onCollapse={onCollapse}
    >
      <iframe
        ref={attachFrame}
        name={`${MCP_APP_FRAME_NAME_PREFIX}${built.frameId}`}
        title={t('components.native-chat.mcpApp.title', '{{server}} app', {
          server: app.server
        })}
        srcDoc={built.srcDoc}
        // Never allow-same-origin: the opaque origin keeps the app away from Orca's own.
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        className={cn('block w-full border-0 bg-transparent', lifted ? 'min-h-0 flex-1' : 'h-full')}
        style={{
          colorScheme: theme.colorScheme,
          pointerEvents: dragPassthrough ? 'none' : undefined
        }}
      />
    </McpAppPresentation>
  )
}
