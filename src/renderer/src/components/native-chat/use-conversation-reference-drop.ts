import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type RefObject
} from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { readConversationReferenceDrag } from '@/lib/conversation-reference-drag'
import { CONVERSATION_REFERENCE_DRAG_TYPE } from '#shared/conversation-reference'
import type { NativeChatComposerInput } from './composer/editor/native-chat-composer-input'
import {
  isConversationReferencePending,
  subscribeToConversationReferencePending
} from '@/store/native-chat/drafts/native-chat-pending-conversation-references'
import {
  addConversationReferenceToComposer,
  registerConversationReferenceComposer,
  type ConversationReferenceComposer
} from './conversation-reference-insertion'

type ConversationReferenceDropArgs = {
  scope: string
  input: RefObject<NativeChatComposerInput | null>
  disabled: boolean
  composing: () => boolean
  targetEnvironmentId?: string
}

export function useConversationReferencePending(scope: string): boolean {
  return useSyncExternalStore(subscribeToConversationReferencePending, () =>
    isConversationReferencePending(scope)
  )
}

export function useNativeChatConversationReferenceDrop(
  scope: string,
  input: RefObject<NativeChatComposerInput | null>,
  disabled: boolean,
  composing: () => boolean,
  targetEnvironmentId?: string
) {
  return useConversationReferenceDrop({ scope, input, disabled, composing, targetEnvironmentId })
}

/** A composer's drop target for conversation references; `ref` also offers it to menus. */
export function useConversationReferenceDrop({
  scope,
  input,
  disabled,
  composing,
  targetEnvironmentId
}: ConversationReferenceDropArgs) {
  const t = useTranslate()
  const [hover, setHover] = useState(false)
  const element = useRef<HTMLElement | null>(null)
  const live = useRef({ scope, disabled, composing, targetEnvironmentId })
  useLayoutEffect(() => {
    live.current = { scope, disabled, composing, targetEnvironmentId }
  })
  const composer = useMemo<ConversationReferenceComposer>(
    () => ({
      scope: () => live.current.scope,
      input,
      element: () => element.current,
      environmentId: () => live.current.targetEnvironmentId,
      disabled: () => live.current.disabled,
      composing: () => live.current.composing()
    }),
    [input]
  )
  useEffect(() => registerConversationReferenceComposer(composer), [composer])
  const pending = useSyncExternalStore(subscribeToConversationReferencePending, () =>
    isConversationReferencePending(scope)
  )
  const ref = useCallback((node: HTMLElement | null) => {
    element.current = node
  }, [])
  const hasReference = (event: DragEvent): boolean =>
    Array.from(event.dataTransfer.types).includes(CONVERSATION_REFERENCE_DRAG_TYPE)
  return {
    ref,
    pending,
    hover,
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (!hasReference(event)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      // A refused drag must still deliver a drop event so we can explain why.
      event.dataTransfer.dropEffect = 'copy'
      setHover(!disabled && !composing())
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (
        !(event.relatedTarget instanceof Node) ||
        !event.currentTarget.contains(event.relatedTarget)
      ) {
        setHover(false)
      }
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      if (!hasReference(event)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setHover(false)
      const source = readConversationReferenceDrag(event.dataTransfer)
      if (source) {
        void addConversationReferenceToComposer(composer, source)
      } else {
        toast.error(
          t(
            'components.native-chat.conversationReference.unavailable',
            'This conversation cannot be referenced.'
          )
        )
      }
    }
  }
}
