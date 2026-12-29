// One atoms surface in the catalog's own renderer: the vendored MCP Apps bundle in a sandboxed,
// opaque-origin frame — the same carrier the catalog ships to MCP hosts — fed the surface's wire
// messages over the view protocol the chat's app frames already speak. The bundle paints every
// atom (and every basic component, via its v1.0 standard renderers), reports its height, and
// posts each button action back as the wire envelope the native path serializes.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import {
  MCP_APP_FRAME_NAME_PREFIX,
  type McpAppCsp
} from '#shared/native-chat/mcp-apps/native-chat-mcp-app'
import { buildMcpAppDocument } from '#shared/native-chat/mcp-apps/native-chat-mcp-app-document'
import type { ActionPayload } from '@a2ui/web_core/v1_0'
import type { A2uiWireMessage } from '#shared/native-chat/a2ui/native-chat-a2ui-schemas'
import { useNativeChatVisualTheme } from '../visuals/use-native-chat-visual-theme'
import { attachMcpAppDocumentLink } from '../../mcp-apps/mcp-app-document-link'
import {
  createMcpAppHost,
  type McpAppHost,
  type McpAppHostContext
} from '../../mcp-apps/mcp-app-host'
import { mcpAppStyleVariables } from '../../mcp-apps/mcp-app-style-variables'
import {
  a2uiClientModel,
  a2uiDeliveredRank,
  a2uiSessionGeneration,
  a2uiSpliceFeed,
  a2uiToolResult,
  registerA2uiAtomFrame,
  saveA2uiClientModel,
  type A2uiAtomFrameHandle
} from './native-chat-a2ui-atom-surfaces'
import { loadA2uiRendererBundle } from './native-chat-a2ui-renderer-bundle'
import { a2uiConnectApproved, approveA2uiConnect, connectGuardScript } from './a2ui-connect-guard'

const MIN_HEIGHT = 80
const MAX_HEIGHT = 2000
const RESERVED_HEIGHT = 320

function originOf(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

const clampHeight = (height: number): number =>
  Number.isFinite(height)
    ? Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height)))
    : RESERVED_HEIGHT

function newProof(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Atoms reach for remote images, fonts and the live-feed proxies by design; everything else stays
// 'none'. The opaque origin and the sandbox keep the frame out of Orca's own document either way.
const ATOMS_FRAME_CSP: McpAppCsp = { resourceDomains: ['https:'], connectDomains: ['https:'] }

export function A2uiAtomSurfaceFrame({
  sessionId,
  surfaceId,
  fenceTheme,
  sendAction,
  fallback
}: {
  sessionId: string
  surfaceId: string
  /** The fence's `theme=` parameter: the surface's theme, carried in the host context. */
  fenceTheme?: 'light' | 'dark'
  sendAction: ((payload: ActionPayload) => void) | undefined
  /** What the base document renderers draw when the bundle never arrives. */
  fallback: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const boxRef = useRef<HTMLDivElement | null>(null)
  const theme = useNativeChatVisualTheme(boxRef)
  const [html, setHtml] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  // The guard's unanswered destination questions, and the link post that answers them. Every
  // held request for an origin answers together: the control permits repeated submissions.
  const [pendingConnects, setPendingConnects] = useState<{ origin: string; ids: number[] }[]>([])
  const replyRef = useRef<((message: unknown) => void) | null>(null)
  const [height, setHeight] = useState(RESERVED_HEIGHT)
  const [size, setSize] = useState({ width: 0, maxHeight: MAX_HEIGHT })
  const hostRef = useRef<McpAppHost | null>(null)
  // The host reads these live, so a theme or size change reaches the frame's session.
  const current = useRef({ theme, size, sendAction, fenceTheme })
  useLayoutEffect(() => {
    current.current = { theme, size, sendAction, fenceTheme }
  })
  // Built once per mount: the document's first theme paints it, later ones arrive as context
  // changes — and a rebuilt srcDoc would reload the frame and strand its document link.
  const [built] = useState(() => ({ proof: newProof(), scheme: theme.colorScheme }))

  useEffect(() => {
    let live = true
    void loadA2uiRendererBundle()
      .then((loaded) => {
        if (live) {
          setHtml(loaded)
        }
      })
      .catch(() => {
        if (live) {
          setFailed(true)
        }
      })
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    const box = boxRef.current
    if (box === null) {
      return
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setSize({ width: Math.round(entry.contentRect.width), maxHeight: MAX_HEIGHT })
      }
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    hostRef.current?.updateHostContext()
  }, [theme.colorScheme, size.width, fenceTheme])

  const attachFrame = useCallback(
    (frame: HTMLIFrameElement | null): (() => void) | undefined => {
      if (frame === null) {
        return undefined
      }
      const hostContext = (): McpAppHostContext => ({
        // The fence's theme wins: the bundle's v1 decode replaces the payload with its own
        // {title, theme, blocks}, dropping any top-level theme the payload carried.
        theme: current.current.fenceTheme ?? current.current.theme.colorScheme,
        styles: { variables: mcpAppStyleVariables(current.current.theme.tokens) },
        displayMode: 'inline',
        availableDisplayModes: ['inline'],
        containerDimensions: current.current.size,
        platform: isWebClientLocation() ? 'web' : 'desktop',
        locale: navigator.language,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        userAgent: 'orca-a2ui/1',
        deviceCapabilities: {
          touch: window.matchMedia('(pointer: coarse)').matches,
          hover: window.matchMedia('(hover: hover)').matches
        }
      })
      let host: McpAppHost
      // The document's listeners exist only once it has posted initialized; a delta posted
      // earlier — the record's forward, before the handshake even lands — would vanish into the
      // unconnected port. Hold them until the document is ready, then deliver in order behind
      // the snapshot the host stores for initialize.
      let documentReady = false
      const held: unknown[] = []
      const post = (message: unknown): void => {
        if (documentReady && link.connected()) {
          link.post(message)
          return
        }
        held.push(message)
      }
      let link = attachMcpAppDocumentLink(
        frame,
        built.proof,
        (data) => {
          // The guard's destination question: an approved origin answers itself over the link,
          // an unknown one waits on the strip above the frame.
          const connect = isRecord(data) ? data.orcaConnect : undefined
          if (
            isRecord(connect) &&
            typeof connect.id === 'number' &&
            typeof connect.url === 'string'
          ) {
            const origin = originOf(connect.url)
            const questionId = connect.id
            if (origin === null) {
              post({ orcaConnectReply: { id: questionId, allow: false } })
              return
            }
            if (a2uiConnectApproved(sessionId, origin)) {
              post({ orcaConnectReply: { id: questionId, allow: true } })
              return
            }
            setPendingConnects((current) => {
              const pending = current.find((entry) => entry.origin === origin)
              if (pending !== undefined) {
                return current.map((entry) =>
                  entry.origin === origin ? { ...entry, ids: [...entry.ids, questionId] } : entry
                )
              }
              return [...current, { origin, ids: [questionId] }]
            })
            return
          }
          // The runtime posts every action twice: the full wire envelope here, and chat text over
          // ui/message. The envelope wins — it is the same payload the native path serializes.
          const envelope = isRecord(data) ? data.a2uiClientMessage : undefined
          if (isRecord(envelope) && isRecord(envelope.action)) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime builds the envelope from the spec's action message shape.
            current.current.sendAction?.(envelope.action as ActionPayload)
            return
          }
          host.receive(data)
          if (isRecord(data) && data.method === 'ui/notifications/initialized' && !documentReady) {
            documentReady = true
            // The registration feed ran before the old frame's snapshot reply could land: the
            // client model arrives now, spliced ahead of the agent writes that landed since,
            // and held deltas stack over both. A newer departing snapshot supersedes a buffered
            // replay's root restore, so the feed rebuilds against it instead of letting the stale
            // restore land on top of the newer one.
            const saved = a2uiClientModel(sessionId, surfaceId)
            const newerSnapshot = saved !== undefined && saved.version !== fedVersion
            if (newerSnapshot) {
              link.post(a2uiToolResult(a2uiSpliceFeed(sessionId, surfaceId)))
            }
            for (const message of held.splice(0)) {
              if (newerSnapshot && replays.has(message)) {
                continue
              }
              link.post(message)
            }
          }
        },
        () => {
          hostRef.current = null
          host.dispose()
          link.dispose()
        }
      )
      host = createMcpAppHost({
        appVersion: '1',
        csp: ATOMS_FRAME_CSP,
        post: link.post,
        hostContext,
        callTool: async () => ({ content: [] }),
        readResource: async () => ({}),
        openLink: async (url) => {
          openOwnedHttpLink(url, { sourceOwner: { kind: 'local' }, forceSystemBrowser: true })
        },
        onSizeChanged: (reported) => setHeight(clampHeight(reported)),
        onRequestTeardown: () => {},
        // The ack only: the action itself rides the envelope above, and resolving is what turns
        // the clicked button's status to "Sent".
        extras: { sendMessage: async () => {} }
      })
      hostRef.current = host
      replyRef.current = post
      // The snapshot reply arrives after the frame detaches, and the link's source check wants
      // a contentWindow a detached frame no longer has: the parent listens on the window. The
      // proof binds the document's pushes — a sibling frame has its own — and the generation
      // drops a retired session's delayed snapshot.
      const generation = a2uiSessionGeneration(sessionId)
      const onWindowMessage = (event: MessageEvent): void => {
        const data: unknown = event.data
        if (!isRecord(data)) {
          return
        }
        if (isRecord(data.orcaSnapshot) && data.orcaSnapshot.proof === built.proof) {
          const rank = a2uiDeliveredRank(sessionId, surfaceId)
          const surfaces = data.orcaSnapshot.surfaces
          if (isRecord(surfaces)) {
            // The pagehide push carries the document's whole store; this frame owns one surface.
            if (surfaceId in surfaces) {
              saveA2uiClientModel(sessionId, surfaceId, surfaces[surfaceId], rank, generation)
            }
            return
          }
          if (data.orcaSnapshot.surfaceId === surfaceId) {
            saveA2uiClientModel(sessionId, surfaceId, data.orcaSnapshot.model, rank, generation)
          }
          return
        }
        const submit = data.orcaSubmit
        if (isRecord(submit) && submit.proof === built.proof && typeof submit.url === 'string') {
          // The parent's fetch is not under the frame's HTTPS-only connection policy: an
          // agent-provided http write_url would carry the word over cleartext.
          let secure = false
          try {
            secure = new URL(submit.url).protocol === 'https:'
          } catch {
            secure = false
          }
          if (secure) {
            void fetch(submit.url, {
              method: typeof submit.method === 'string' ? submit.method : 'GET',
              body: submit.body as BodyInit | undefined,
              redirect: 'manual'
            }).catch((error: unknown) => {
              console.error('a2ui mediated submission failed', submit.url, error)
            })
          }
        }
      }
      window.addEventListener('message', onWindowMessage)
      // setToolCall is one-shot per completed call: the first feed is the snapshot the
      // initialize handshake carries, and every later feed rides the notification path —
      // held until the document is ready, like the deltas.
      let snapshotSent = false
      // The snapshot version the registration feed carried: when a newer one lands before
      // initialization, the flip restores that one instead of the older feed.
      let fedVersion = -1
      // The buffered replays: a feed after the registration feed rebuilds the surface from the log,
      // and its root restore goes stale when a newer departing snapshot lands before initialization.
      const replays = new Set<unknown>()
      const handle: A2uiAtomFrameHandle = {
        feed: (messages: readonly A2uiWireMessage[]) => {
          if (snapshotSent) {
            const replay = a2uiToolResult(messages)
            replays.add(replay)
            post(replay)
            return
          }
          snapshotSent = true
          fedVersion = a2uiClientModel(sessionId, surfaceId)?.version ?? -1
          host.setToolCall({
            input: {},
            result: { content: [], structuredContent: { messages } }
          })
        },
        post
      }
      const unregister = registerA2uiAtomFrame(sessionId, surfaceId, handle)
      return () => {
        unregister()
        hostRef.current = null
        replyRef.current = null
        // The old document holds the client edits until it goes: the pagehide push is the
        // reliable leg, the port request a second chance while it lives, and the window
        // listener outlives the detach by the same moment.
        link.post({ orcaSnapshotRequest: { surfaceId } })
        const timer = setTimeout(() => {
          window.removeEventListener('message', onWindowMessage)
          host.dispose()
          link.dispose()
        }, 150)
        return () => clearTimeout(timer)
      }
    },
    [built, sessionId, surfaceId]
  )

  const srcDoc =
    html === null
      ? null
      : buildMcpAppDocument({
          html,
          csp: ATOMS_FRAME_CSP,
          colorScheme: built.scheme,
          proof: built.proof,
          guard: connectGuardScript(built.proof)
        })

  if (failed) {
    return <>{fallback}</>
  }

  const allowConnect = (entry: { origin: string; ids: number[] }): void => {
    approveA2uiConnect(sessionId, entry.origin)
    setPendingConnects((current) => current.filter((held) => held.origin !== entry.origin))
    for (const id of entry.ids) {
      replyRef.current?.({ orcaConnectReply: { id, allow: true } })
    }
  }

  return (
    <div className="w-full">
      {pendingConnects.length > 0 ? (
        <div className="mb-2 flex flex-col gap-2 rounded-lg border border-border bg-card px-3 py-2">
          {pendingConnects.map((entry) => (
            <div key={entry.origin} className="flex flex-row items-center justify-between gap-3">
              <span className="text-xs text-muted-foreground">
                {t(
                  'components.native-chat.a2uiSurfaceFrame.connectPrompt',
                  'This surface sends typed input to {{origin}}.',
                  {
                    origin: entry.origin
                  }
                )}
              </span>
              <button
                type="button"
                onClick={() => allowConnect(entry)}
                className="shrink-0 rounded-md border border-border px-2 py-1 text-xs font-medium hover:bg-accent"
              >
                {t('components.native-chat.a2uiSurfaceFrame.connectAllow', 'Allow')}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div
        ref={boxRef}
        className="w-full overflow-hidden rounded-lg border border-border"
        style={{ height }}
      >
        {srcDoc === null ? null : (
          <iframe
            ref={attachFrame}
            srcDoc={srcDoc}
            title={t('components.native-chat.a2uiSurfaceFrame.title', 'A2UI surface')}
            // The navigation guard registers host-named frames: an atoms anchor navigating the
            // iframe in place stays contained instead of tearing the document link down.
            name={`${MCP_APP_FRAME_NAME_PREFIX}${built.proof}`}
            // Never allow-same-origin: the opaque origin keeps the renderer away from Orca's own.
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            className="block h-full w-full border-0 bg-transparent"
            style={{ colorScheme: theme.colorScheme }}
          />
        )}
      </div>
    </div>
  )
}
