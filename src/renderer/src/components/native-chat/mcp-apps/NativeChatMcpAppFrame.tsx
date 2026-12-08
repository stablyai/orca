import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject
} from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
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
import { attachMcpAppDocumentLink } from './mcp-app-document-link'
import { askWithPromptSignal } from './mcp-app-prompt-signal'
import { createMcpAppHost, type McpAppHost, type McpAppHostContext } from './mcp-app-host'
import { mcpAppStyleVariables } from './mcp-app-style-variables'
import { callMcpAppTool, readMcpAppResource, type McpAppRow } from './mcp-app-requests'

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
  const theme = useNativeChatVisualTheme(themeScope)
  const dragPassthrough = useWebviewDragPassthroughActive()
  const boxRef = useRef<HTMLDivElement | null>(null)
  const hostRef = useRef<McpAppHost | null>(null)
  const [width, setWidth] = useState(0)
  const [height, setHeight] = useState(MCP_APP_RESERVED_HEIGHT)
  const [stopped, setStopped] = useState<Stopped | null>(null)
  // The host reads these live, so the app's session survives theme and size changes.
  const live = useRef({ theme, width, row, app, snapshot, appVersion, confirmDialog, t, onRetired })
  useLayoutEffect(() => {
    live.current = { theme, width, row, app, snapshot, appVersion, confirmDialog, t, onRetired }
  }, [app, appVersion, confirmDialog, onRetired, row, snapshot, t, theme, width])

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
    setWidth(box.clientWidth)
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setWidth(Math.round(entry.contentRect.width))
      }
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [])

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
        displayMode: 'inline',
        availableDisplayModes: ['inline'],
        containerDimensions: { width: live.current.width, maxHeight: MAX_HEIGHT },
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
        }
      )
      // A prompt still showing when the frame goes is withdrawn.
      const prompts = new AbortController()
      const confirmTool = async (tool: string, args: Record<string, unknown>): Promise<boolean> => {
        const { confirmDialog, t } = live.current
        return confirmDialog
          ? askWithPromptSignal(prompts.signal, (signal) =>
              confirmDialog({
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
                surface: 'security',
                signal
              })
            )
          : false
      }
      const host = createMcpAppHost({
        appVersion,
        csp: snapshot.csp,
        post: link.post,
        hostContext,
        callTool: (name, args) =>
          callMcpAppTool(row, name, args, (tool) => confirmTool(tool, args)),
        readResource: (uri) => readMcpAppResource(row, uri),
        openLink: async (url) => {
          // A click in the app, not a page that opens links as it loads.
          if (document.activeElement !== frame || navigator.userActivation?.isActive !== true) {
            throw new Error('Links open only from a click in the app.')
          }
          // The app's server is no workspace's host; the link always leaves Orca for the browser.
          openOwnedHttpLink(url, { sourceOwner: { kind: 'local' }, forceSystemBrowser: true })
        },
        onSizeChanged: (reported) => setHeight(clampHeight(reported)),
        onRequestTeardown: () => {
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
    hostRef.current?.updateHostContext()
  }, [theme, width])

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
    <div
      ref={boxRef}
      // Content-box keeps the frame at the height the app reported.
      className={cn(
        'w-full overflow-hidden',
        app.prefersBorder === true && 'box-content rounded-lg border border-border'
      )}
      style={{ height }}
    >
      <iframe
        ref={attachFrame}
        name={`${MCP_APP_FRAME_NAME_PREFIX}${built.proof}`}
        title={t('components.native-chat.mcpApp.title', '{{server}} app', { server: app.server })}
        srcDoc={built.srcDoc}
        // Never allow-same-origin: the opaque origin keeps the app away from Orca's own.
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        className="block size-full border-0 bg-transparent"
        style={{
          colorScheme: theme.colorScheme,
          pointerEvents: dragPassthrough ? 'none' : undefined
        }}
      />
    </div>
  )
}
