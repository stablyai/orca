import { A2UIEngineProvider, A2UIRenderer, type UserAction } from '@genui/a2ui-react-native'
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { parseA2uiFenceSource } from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-fence'
import type { A2uiWireMessage } from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-schemas'
import { mobileA2uiEnvelopeShim } from './mobile-a2ui-envelope-shim'
import {
  claimFedSource,
  feedMobileA2uiEnvelopes,
  getMobileA2uiEngine,
  replayPendingMobileA2uiEnvelopes
} from './mobile-a2ui-engine-registry'
import { MobileNativeChatA2uiContext } from './mobile-native-chat-a2ui-context'
import { MobileNativeChatMarkdownRowKeyContext } from '../transcript/viewport/mobile-native-chat-disclosure-store'

/** The fence body's surfaces behind the session's live engine; no provider or a malformed body falls back to code. */
export function MobileA2uiSurfaceHost({
  source,
  fallback
}: {
  source: string
  /** What the base document renderers draw when no surface can come of the fence. */
  fallback: ReactNode
}): ReactNode {
  const context = useContext(MobileNativeChatA2uiContext)
  const parsed = useMemo(
    () => (context === null ? undefined : parseA2uiFenceSource(source)),
    [context, source]
  )
  if (context === null || parsed === undefined || parsed.status === 'malformed') {
    return <>{fallback}</>
  }
  return (
    <MobileA2uiSurfaceEngine
      sessionId={context.sessionId}
      source={source}
      messages={parsed.messages}
      sendAction={context.sendAction}
    />
  )
}

function MobileA2uiSurfaceEngine({
  sessionId,
  source,
  messages,
  sendAction
}: {
  sessionId: string
  source: string
  messages: readonly A2uiWireMessage[]
  sendAction: (line: string) => void
}): React.JSX.Element {
  const onAction = useCallback(
    (action: UserAction) => {
      sendAction(JSON.stringify({ version: '1.0', action }))
    },
    [sendAction]
  )
  // The transcript row the fence draws in: identical fences in different turns claim different
  // keys, while a remount of the same row still deduplicates (the desktop's messageId mirror).
  const rowKey = useContext(MobileNativeChatMarkdownRowKeyContext)
  const engine = getMobileA2uiEngine(sessionId, onAction)
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const envelopes = useMemo(() => messages.flatMap(mobileA2uiEnvelopeShim), [messages])
  // Ownership (the desktop host's rule): draw only the surfaces this fence's createSurface
  // messages name — an update-only fence feeds without another copy of the session's cards.
  const createdIds = useMemo(
    () =>
      envelopes.flatMap((envelope) =>
        'createSurface' in envelope && envelope.createSurface !== undefined
          ? [envelope.createSurface.surfaceId]
          : []
      ),
    [envelopes]
  )

  useEffect(() => {
    // Synchronous: basic-catalog messages need no RPC, and the feed's emit is what lands the
    // surface. The registry queues updates whose create fence is still out of view.
    if (claimFedSource(`${sessionId}|${rowKey ?? ''}|${source}`)) {
      feedMobileA2uiEnvelopes(sessionId, envelopes)
    }
  }, [engine, envelopes, rowKey, sessionId, source])

  // A queued update lands when its surface appears: the create's emit changes the snapshot.
  useEffect(() => {
    replayPendingMobileA2uiEnvelopes(sessionId)
  }, [sessionId, snapshot])

  return (
    <A2UIEngineProvider engine={engine}>
      {createdIds
        .filter((surfaceId) => snapshot.surfaces.has(surfaceId))
        .map((surfaceId) => (
          <A2UIRenderer key={surfaceId} surfaceId={surfaceId} onAction={onAction} />
        ))}
    </A2UIEngineProvider>
  )
}
