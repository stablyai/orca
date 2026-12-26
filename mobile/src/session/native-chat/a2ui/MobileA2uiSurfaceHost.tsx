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
import { getMobileA2uiEngine } from './mobile-a2ui-engine-registry'
import { MobileNativeChatA2uiContext } from './mobile-native-chat-a2ui-context'

// A re-fed createSurface for a live surfaceId fails as one error envelope, so remounts and replays feed once.
const fedSources = new Set<string>()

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
  const engine = getMobileA2uiEngine(sessionId, onAction)
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot)

  useEffect(() => {
    const key = `${sessionId}|${source}`
    if (fedSources.has(key)) {
      return
    }
    fedSources.add(key)
    // Synchronous: basic-catalog messages need no RPC, and the feed's emit is what lands the surface.
    engine.applyEnvelopes(messages.flatMap(mobileA2uiEnvelopeShim))
  }, [engine, messages, sessionId, source])

  return (
    <A2UIEngineProvider engine={engine}>
      {snapshot.surfaceIds.map((surfaceId) => (
        <A2UIRenderer key={surfaceId} surfaceId={surfaceId} onAction={onAction} />
      ))}
    </A2UIEngineProvider>
  )
}
