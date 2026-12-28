import React, { useState } from 'react'
import { ListEnd, Trash2 } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { useAppStore } from '@/store/index'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { captureNativeChatStagedInput } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { QueuedMessageImageCount } from '@/components/native-chat/queue/NativeChatQueuedMessageImageCount'
import { nativeChatImageLabelCopy } from '@/components/native-chat/media/images/native-chat-image-label'
import { queuedMessageCardLine } from '../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import {
  QUEUED_ROW_REVEAL,
  QueuedMessageRowTool,
  queuedRowToolsMask
} from '@/components/native-chat/queue/NativeChatQueuedMessageRowTools'
import {
  pendingCreationChatDraftScopeKey,
  type PendingQueuedChatMessage
} from '@/lib/workspace/creation/pending-worktree-creation'

const TOOLS_MASK: React.CSSProperties & { '--queued-tools-mask': string } = {
  '--queued-tools-mask': queuedRowToolsMask(1)
}

/** Messages sent behind the first while the worktree is created, drawn as the chat's queue will draw them. */
export function PendingCreationQueuedMessages({
  creationId,
  messages,
  locked,
  onRemoved
}: {
  creationId: string
  messages?: readonly PendingQueuedChatMessage[]
  /** The launch has taken the queue: nothing can be removed from it any more. */
  locked: boolean
  onRemoved?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const imageCopy = nativeChatImageLabelCopy(t)
  const remove = (message: PendingQueuedChatMessage): void => {
    const store = useAppStore.getState()
    const current = store.pendingWorktreeCreations[creationId]
    if (!current || current.chatInputHandedOff) {
      return
    }
    store.updatePendingWorktreeCreation(creationId, {
      queuedChatMessages: (current.queuedChatMessages ?? []).filter(({ id }) => id !== message.id)
    })
    // Its files were held for the send that will now never happen.
    captureNativeChatStagedInput(pendingCreationChatDraftScopeKey(creationId), {
      text: message.text,
      attachments: message.attachments
    }).release()
    onRemoved?.()
  }
  const hasMessages = Boolean(messages?.length)
  // Latch non-empty messages so deleting the last queued row glides closed smoothly.
  const [lastMessages, setLastMessages] = useState(messages)
  if (hasMessages && messages !== lastMessages) {
    setLastMessages(messages)
  }
  const visibleMessages = hasMessages ? messages : lastMessages
  return (
    // Mounted before its first row, so that row is announced.
    <div aria-live="polite" className="shrink-0">
      <Collapse open={hasMessages}>
        {visibleMessages?.length ? (
          <div className="bg-chat-pane px-3 pt-2 sm:px-4">
            <div className="mx-auto w-full max-w-(--chat-content-max-width) rounded-lg border border-border bg-muted/50 text-xs text-muted-foreground shadow-xs">
              <div className="flex h-8 items-center px-3 font-medium text-foreground">
                {t('components.native-chat.queuedMessages.queued', 'Queued')}
              </div>
              <ul
                aria-label={t('components.native-chat.queuedMessages.listLabel', 'Queued messages')}
                className="scrollbar-sleek max-h-40 overflow-y-auto px-1.5 pb-1.5"
              >
                {visibleMessages.map((message) => {
                  const images = message.attachments?.map(({ path }) => ({
                    type: 'image-ref' as const,
                    path
                  }))
                  const line = queuedMessageCardLine({ text: message.text, images }, imageCopy)
                  return (
                    <li
                      key={message.id}
                      tabIndex={-1}
                      className="group/queued relative flex items-center gap-1 px-2.5 py-1.5 outline-none"
                    >
                      <ListEnd className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <p
                        className={cn(
                          'min-w-0 flex-1 truncate text-sm text-foreground',
                          !locked &&
                            'group-hover/queued:[mask-image:var(--queued-tools-mask)] group-has-[:focus-visible]/queued:[mask-image:var(--queued-tools-mask)] [@media(hover:none)]:group-focus-within/queued:[mask-image:var(--queued-tools-mask)]'
                        )}
                        style={TOOLS_MASK}
                        title={line}
                      >
                        {line}
                      </p>
                      <div className="relative flex shrink-0 items-center gap-px">
                        {locked ? null : (
                          <div
                            className={cn(
                              'absolute inset-y-0 right-[calc(100%+1px)] flex items-center transition-opacity motion-reduce:transition-none',
                              QUEUED_ROW_REVEAL
                            )}
                          >
                            <QueuedMessageRowTool
                              label={t('components.native-chat.queuedMessages.delete', 'Delete')}
                              disabled={false}
                              onClick={() => remove(message)}
                            >
                              <Trash2 className="size-3.5" />
                            </QueuedMessageRowTool>
                          </div>
                        )}
                        {images?.length ? (
                          <QueuedMessageImageCount
                            images={images}
                            className="h-6 rounded-md px-1"
                          />
                        ) : null}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          </div>
        ) : null}
      </Collapse>
    </div>
  )
}
