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
import { a2uiExtensionSurfaceIds } from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-atoms'
import { mobileA2uiEnvelopeShim } from './mobile-a2ui-envelope-shim'
import {
  claimFedSource,
  feedMobileA2uiEnvelopes,
  getMobileA2uiEngine,
  replayPendingMobileA2uiEnvelopes
} from './mobile-a2ui-engine-registry'
import { MobileNativeChatA2uiContext } from './mobile-native-chat-a2ui-context'
import { MobileNativeChatMessageOrderContext } from '../transcript/mobile-native-chat-message-order'
import type { A2uiTranscriptRank } from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-order'
import { MobileNativeChatMarkdownRowKeyContext } from '../transcript/viewport/mobile-native-chat-disclosure-store'

/** The fence body's surfaces behind the session's live engine; no provider or a malformed body falls back to code. */
export function MobileA2uiSurfaceHost({
  source,
  occurrence,
  fallback
}: {
  source: string
  /** The fence's index in its row: identical fences in one block claim different feed keys. */
  occurrence: number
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
  // The mobile engine carries the basic catalog only: an atoms fence stays code rather than
  // drawing a card with its atoms missing. Desktop's frame draws them.
  if (a2uiExtensionSurfaceIds(parsed.messages).size > 0) {
    return <>{fallback}</>
  }
  return (
    <MobileA2uiSurfaceEngine
      sessionId={context.sessionId}
      source={source}
      occurrence={occurrence}
      messages={parsed.messages}
      sendAction={context.sendAction}
    />
  )
}

function MobileA2uiSurfaceEngine({
  sessionId,
  source,
  occurrence,
  messages,
  sendAction
}: {
  sessionId: string
  source: string
  occurrence: number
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
  // The row's stable transcript order, so updates that mount out of sequence replay in
  // sequence. Fences in one message share the message rank: the fence's own position breaks the
  // tie, so a details-collapse that mounts an earlier fence late cannot overwrite a later value.
  const messageOrder = useContext(MobileNativeChatMessageOrderContext)
  const order = useMemo<A2uiTranscriptRank>(
    () =>
      messageOrder === undefined
        ? { space: 0, sequence: 0, index: 0, fence: occurrence }
        : { ...messageOrder, fence: occurrence },
    [messageOrder, occurrence]
  )
  const engine = getMobileA2uiEngine(sessionId, onAction)
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const envelopes = useMemo(() => messages.flatMap(mobileA2uiEnvelopeShim), [messages])
  // Ownership (the desktop host's rule): draw only the surfaces this fence's createSurface
  // messages name — an update-only fence feeds without another copy of the session's cards.
  const createdIds = useMemo(
    () => [
      ...new Set(
        envelopes.flatMap((envelope) =>
          'createSurface' in envelope && envelope.createSurface !== undefined
            ? [envelope.createSurface.surfaceId]
            : []
        )
      )
    ],
    [envelopes]
  )

  useEffect(() => {
    // Synchronous: basic-catalog messages need no RPC, and the feed's emit is what lands the
    // surface. The registry queues updates whose create fence is still out of view.
    if (claimFedSource(`${sessionId}|${rowKey ?? ''}|${occurrence}|${source}`)) {
      feedMobileA2uiEnvelopes(sessionId, envelopes, order)
    }
  }, [engine, envelopes, occurrence, order, rowKey, sessionId, source])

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
