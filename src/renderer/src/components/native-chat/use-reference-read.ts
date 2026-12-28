import { useCallback, useContext } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  ConversationReferencePageSchema,
  type ConversationReferenceRead,
  type ConversationReferencePage
} from '#shared/conversation-reference'
import { NativeChatMarkdownImageOwnerContext } from './media/images/native-chat-markdown-image-owner'

export function useReferenceRead() {
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const target = owner?.runtimeContext?.target
  return useCallback(
    async (request: ConversationReferenceRead) => {
      if (request.activity && target?.kind === 'environment') {
        const page = await callRuntimeRpc<ConversationReferencePage>(
          target,
          'conversation.read',
          request,
          { background: !request.activity.retry && !request.activity.citation }
        )
        return ConversationReferencePageSchema.parse(page)
      }
      return window.api.aiVault.readConversationReference(request)
    },
    [target]
  )
}

export function pollConversationReference(
  read: () => Promise<void>,
  delay: number,
  immediate: boolean
): () => void {
  let timer: number | undefined
  let stopped = false
  const schedule = () => {
    if (!stopped) {
      timer = window.setTimeout(() => void read().then(schedule), delay)
    }
  }
  if (immediate) {
    void read().then(schedule)
  } else {
    schedule()
  }
  return () => {
    stopped = true
    window.clearTimeout(timer)
  }
}
