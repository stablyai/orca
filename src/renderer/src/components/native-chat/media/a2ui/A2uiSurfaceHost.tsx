import { A2uiSurface } from '@a2ui/react'
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { parseA2uiFenceSource } from '#shared/native-chat/a2ui/native-chat-a2ui-fence'
import type {
  A2uiCreateSurface,
  A2uiWireMessage
} from '#shared/native-chat/a2ui/native-chat-a2ui-schemas'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { sendStructuredAgentSessionMessage } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { a2uiExtensionSurfaceIds } from '#shared/native-chat/a2ui/native-chat-a2ui-atoms'
import { useNativeChatVisualTheme } from '../visuals/use-native-chat-visual-theme'
import { NativeChatMessageOrderContext } from '../../messages/rows/native-chat-message-order'
import type { A2uiTranscriptRank } from '#shared/native-chat/a2ui/native-chat-a2ui-order'
import { createA2uiActionSender } from './native-chat-a2ui-action'
import { A2uiAtomSurfaceFrame } from './A2uiAtomSurfaceFrame'
import {
  claimFedSource,
  feedA2uiMessages,
  getA2uiProcessor,
  setA2uiActionSender
} from './native-chat-a2ui-processor-registry'
import {
  a2uiDeliveredRank,
  a2uiSessionGeneration,
  getA2uiAtomsSelection,
  recordA2uiAtomFence,
  saveA2uiClientModel,
  subscribeA2uiAtomsSelection
} from './native-chat-a2ui-atom-surfaces'

const unsubscribed = (): void => {}
const noAtoms: ReadonlySet<string> = new Set()

// The wire envelopes' index signatures keep a bare property access at unknown; the guard re-types it.
function namesCreateSurface(
  message: A2uiWireMessage
): message is A2uiWireMessage & { createSurface: A2uiCreateSurface } {
  return 'createSurface' in message
}

/** The fence body's surfaces behind the session's live processor; one per surfaceId it creates. */

/** The fence body's surfaces: one per surfaceId its createSurface messages name, off the session's live processor. */
export function A2uiSurfaceHost({
  messageId,
  source,
  occurrence,
  fenceTheme,
  fallback
}: {
  messageId: string
  source: string
  /** The fence's line in its message: identical fences in one message claim different feed
   *  keys, while a remount of the same fence still deduplicates. */
  occurrence: number
  /** The fence's `theme=` parameter, when it carries one: the surface's theme, not the chat's. */
  fenceTheme?: 'light' | 'dark'
  /** What the base document renderers draw when no surface can come of the fence. */
  fallback: ReactNode
}): React.JSX.Element | null {
  // The render reads the processor's mutable surfaces map; the compiler can't see inside
  // getSurfaces(), so it would cache the element on keys the map's mutations never change.
  'use no memo'
  const owner = useNativeChatVisualOwner()
  // The row's stable transcript order; fences in one message share the message rank, and the
  // fence's own position breaks the tie so a late-mounted earlier fence cannot win. Memoized so
  // the feed effect does not see a fresh object every render.
  const messageOrder = useContext(NativeChatMessageOrderContext)
  const order = useMemo<A2uiTranscriptRank | undefined>(
    () => (messageOrder === undefined ? undefined : { ...messageOrder, fence: occurrence }),
    [messageOrder, occurrence]
  )
  const sessionId = owner?.sessionId ?? null
  // A later updateComponents can select atoms for a surface created with basics only; the
  // selection is session state, swapped immutably so its identity is what re-renders this host.
  const selectedAtoms = useSyncExternalStore(
    useCallback(
      (notify) =>
        sessionId === null ? unsubscribed : subscribeA2uiAtomsSelection(sessionId, notify),
      [sessionId]
    ),
    useCallback(
      () => (sessionId === null ? noAtoms : getA2uiAtomsSelection(sessionId)),
      [sessionId]
    )
  )
  const containerRef = useRef<HTMLDivElement | null>(null)
  const theme = useNativeChatVisualTheme(containerRef)
  const [, setSurfaceCount] = useState(0)

  const parsed = useMemo(
    () => (owner === null ? undefined : parseA2uiFenceSource(source)),
    [owner, source]
  )
  const sendAction =
    owner === null
      ? undefined
      : createA2uiActionSender({
          sessionId: owner.sessionId,
          target: owner.target,
          sender: sendStructuredAgentSessionMessage
        })
  // Set every render: the registry's handler reads the sender at action time, so a migrated session reaches the latest target.
  if (sendAction !== undefined && owner !== null) {
    setA2uiActionSender(owner.sessionId, sendAction)
  }
  const processor =
    owner !== null && parsed?.status === 'parsed' ? getA2uiProcessor(owner.sessionId) : undefined

  const createdIds = useMemo(
    () =>
      parsed?.status === 'parsed'
        ? parsed.messages.flatMap((message) =>
            namesCreateSurface(message) ? [message.createSurface.surfaceId] : []
          )
        : [],
    [parsed]
  )

  // The surfaces the bundle's frame draws instead of the native path: this fence's own atoms
  // creates, plus anything a fence this session recorded as atoms. atomsVersion is the recompute
  // trigger; the selection itself is read inside.
  const extensionSurfaceIds = useMemo(() => {
    const own =
      parsed?.status === 'parsed' ? a2uiExtensionSurfaceIds(parsed.messages) : new Set<string>()
    if (selectedAtoms.size === 0) {
      return own
    }
    return new Set([...own, ...selectedAtoms])
  }, [parsed, selectedAtoms])

  // A selection switch replaces the native surface with the frame, and the frame's registration
  // feed replays the agent log: the live native model, user edits included, rides into the
  // snapshot the splice restores. The first run only records the carriers; a remount's frame
  // saves its own model on pagehide, so only a switch transfers.
  const carrierRef = useRef<ReadonlySet<string> | null>(null)
  useEffect(() => {
    const previous = carrierRef.current
    carrierRef.current = extensionSurfaceIds
    if (previous === null || owner === null || processor === undefined) {
      return
    }
    for (const id of extensionSurfaceIds) {
      if (previous.has(id)) {
        continue
      }
      const model = processor.getSurfaces().get(id)?.dataModel.get('/')
      if (model !== undefined) {
        saveA2uiClientModel(
          owner.sessionId,
          id,
          model,
          a2uiDeliveredRank(owner.sessionId, id),
          a2uiSessionGeneration(owner.sessionId)
        )
      }
    }
  }, [extensionSurfaceIds, owner, processor])

  useEffect(() => {
    if (owner === null || processor === undefined || parsed?.status !== 'parsed') {
      return
    }
    const bump = (): void => setSurfaceCount((count) => count + 1)
    const created = processor.onSurfaceCreated(bump)
    const deleted = processor.onSurfaceDeleted(bump)
    // Synchronous on purpose: basic-catalog messages need no RPC, and an async feed yields
    // between the bump that schedules the render and the surface landing in it. The registry
    // splits the batch: updates whose create fence is still out of view queue for its landing.
    if (claimFedSource(`${owner.sessionId}|${messageId}|${occurrence}|${source}`)) {
      feedA2uiMessages(owner.sessionId, parsed.messages, order)
      recordA2uiAtomFence(owner.sessionId, parsed.messages, order)
    }
    // The surface may predate this host — a later turn's update fence — so read the processor again.
    bump()
    return () => {
      created.unsubscribe()
      deleted.unsubscribe()
    }
  }, [messageId, occurrence, owner, parsed, processor, source, fenceTheme, order])

  if (owner === null || parsed === undefined || parsed.status === 'malformed') {
    return <>{fallback}</>
  }
  if (createdIds.length === 0) {
    return null
  }
  const surfaces = processor?.getSurfaces()
  return (
    <div
      ref={containerRef}
      className={(fenceTheme ?? theme.colorScheme) === 'dark' ? 'a2ui-dark' : 'a2ui-light'}
    >
      {createdIds.map((id) => {
        if (extensionSurfaceIds.has(id)) {
          return (
            <A2uiAtomSurfaceFrame
              key={id}
              sessionId={owner.sessionId}
              surfaceId={id}
              fenceTheme={fenceTheme}
              sendAction={sendAction}
              fallback={fallback}
            />
          )
        }
        const surface = surfaces?.get(id)
        return surface === undefined ? null : <A2uiSurface key={id} surface={surface} />
      })}
    </div>
  )
}
