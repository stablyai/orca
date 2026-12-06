import type {
  SessionOptionDescriptor,
  SessionOptionsSurface,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { useNativeChatViewGuard } from '../../../pane/ownership/native-chat-view-memory'
import { runSessionOptionSurfaceCall } from './native-chat-session-option-surface-call'

/** A descriptor write in flight; its value shows until it settles. */
export type PendingPick = { id: string; value?: SessionOptionValue }
const NO_PENDING_PICKS: ReadonlyMap<string, PendingPick> = new Map()

export function useNativeChatSessionOptionPicks(surface: SessionOptionsSurface | null): {
  pending: ReadonlyMap<string, PendingPick>
  readPending: () => ReadonlyMap<string, PendingPick>
  setOption: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => Promise<boolean>
  invokeAction: (descriptor: SessionOptionDescriptor) => void
} {
  // Kept with the chat tab: a view released while a pick is being set returns still showing it pending.
  const [pending, setPending, readPending] = useNativeChatViewGuard(
    'session-option-picks',
    NO_PENDING_PICKS
  )
  const markPending = (id: string) => (pick: PendingPick | null) => {
    setPending((current) => {
      const next = new Map(current)
      if (pick === null) {
        next.delete(id)
      } else {
        next.set(id, pick)
      }
      // Back at the empty default, the kept entry is deleted.
      return next.size === 0 ? NO_PENDING_PICKS : next
    })
  }

  const setOption = (
    descriptor: SessionOptionDescriptor,
    value: SessionOptionValue
  ): Promise<boolean> => {
    if (surface && !readPending().has(descriptor.id)) {
      return runSessionOptionSurfaceCall(
        { id: descriptor.id, value },
        markPending(descriptor.id),
        () => surface.setOption(descriptor.id, value)
      )
    }
    return Promise.resolve(false)
  }

  const invokeAction = (descriptor: SessionOptionDescriptor): void => {
    if (surface && !readPending().has(descriptor.id)) {
      runSessionOptionSurfaceCall({ id: descriptor.id }, markPending(descriptor.id), () =>
        surface.invokeAction(descriptor.id)
      )
    }
  }

  return { pending, readPending, setOption, invokeAction }
}
