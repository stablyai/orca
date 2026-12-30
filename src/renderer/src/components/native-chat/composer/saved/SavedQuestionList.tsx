import { useEffect, useId, useRef, useState } from 'react'
import { GitFork, ListEnd, ArrowDown, ArrowUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { queuedMessageCardLine } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import { nativeChatImageLabelCopy } from '../../media/images/native-chat-image-label'
import { NativeChatPendingIcon } from '../../queue/NativeChatPendingIcon'
import { QueuedMessageRowTool } from '../../queue/NativeChatQueuedMessageRowTools'
import { NativeChatQueueFoldButton } from '../../queue/NativeChatQueueHeader'
import { NativeChatQueuedMessageRowBody } from '../../queue/NativeChatQueuedMessageRowBody'
import { QueuedMessageSendButton } from '../../queue/NativeChatQueuedMessageSendButton'
import { QueuedMessageImageCount } from '../../queue/NativeChatQueuedMessageImageCount'
import {
  NativeChatQueuedMessageComposer,
  type QueuedEditAttachTarget
} from '../../queue/editing/NativeChatQueuedMessageComposer'
import { refocusAfterQueueAction } from '../../queue/native-chat-queue-refocus'
import { useNativeChatQueueRoom } from '../../queue/use-native-chat-queue-room'
import { questionStorageError } from './save-composer-question'
import { waitForQuestionDelivery } from '@/store/native-chat/drafts/saved-questions'
import type { useSavedQuestions } from './use-saved-questions'
import { useSavedQuestionEditor } from './use-saved-question-editor'

type ListProps = ReturnType<typeof useSavedQuestions> & {
  epoch?: string
  floor?: number
  blocked?: string
  queued: number
  editAttachTo?: QueuedEditAttachTarget
  focusComposer?: () => void
  queueEditing?: boolean
}

export function SavedQuestionList({
  rows,
  change,
  send,
  read,
  failed,
  blocked,
  forkBlocked,
  epoch,
  floor = 0,
  queued,
  sending,
  editAttachTo,
  focusComposer,
  queueEditing
}: ListProps): React.JSX.Element | null {
  const t = useTranslate()
  const ref = useRef<HTMLDivElement>(null)
  const unit = useRef<HTMLSpanElement>(null)
  const listId = useId()
  const [expanded, setExpanded] = useState<boolean>()
  const [deleting, setDeleting] = useState<string>()
  const { editor, start } = useSavedQuestionEditor(
    editAttachTo?.transport.sessionId,
    rows,
    change,
    focusComposer
  )
  const cap = useNativeChatQueueRoom(ref, unit, () => {
    // Preserve an open editor or focused row, including when the list opened automatically.
    const focused = ref.current?.querySelector('ul:focus-within')
    setExpanded(expanded !== false && (editor || focused) ? true : undefined)
  })
  const open = expanded ?? (cap > 1 && (cap > 3 || !queued))
  const count = rows.length
  const label = t('components.native-chat.savedQuestions.title', 'Saved drafts')
  if (!count && !failed) {
    return null
  }
  return (
    <div
      ref={ref}
      data-composer-tray-item=""
      data-composer-tray-row=""
      data-saved-questions=""
      data-expanded={open}
      className="@container relative min-w-0 text-xs text-muted-foreground"
    >
      <span ref={unit} aria-hidden className="pointer-events-none absolute h-1 w-0" />
      <div className="flex h-8 items-center gap-1 px-1.5" data-native-chat-dock-pinned="">
        <NativeChatQueueFoldButton
          state={`${label} • ${count}`}
          expanded={open}
          listId={listId}
          onToggle={() => setExpanded(!open)}
        />
        <span className="truncate pr-1.5">
          {t('components.native-chat.savedQuestions.manual', 'Manual only')}
        </span>
      </div>
      {failed ? (
        <div role="alert" className="px-2 pb-1 text-destructive">
          {questionStorageError()}{' '}
          <Button size="xs" variant="ghost-inset" onClick={read}>
            {t('components.native-chat.savedQuestions.retry', 'Retry')}
          </Button>
        </div>
      ) : null}

      {open ? (
        <ul
          id={listId}
          aria-label={label}
          className="scrollbar-sleek overflow-y-auto overscroll-contain px-1.5 pb-1.5"
          style={{ maxHeight: cap === 1 ? '6rem' : cap === 3 || queued ? '7.5rem' : '11rem' }}
        >
          {rows.map((item, index) => {
            const images = item.images?.length
              ? item.images.map((image) => ({ type: 'image-ref' as const, path: image.path }))
              : undefined
            if (editor?.messageId === item.id) {
              return (
                <li key={item.id}>
                  <NativeChatQueuedMessageComposer
                    editor={editor}
                    attachTo={editAttachTo}
                    images={images ? <QueuedMessageImageCount images={images} /> : null}
                  />
                </li>
              )
            }
            const stale = epoch && (item.epoch !== epoch || (item.sequence ?? 0) < floor)
            const checking = !!item.operation && sending !== item.id
            const reason = stale
              ? t(
                  'components.native-chat.savedQuestions.previous',
                  'Previous context. Copy or delete this draft.'
                )
              : blocked
            const move = (to: string) => void change({ kind: 'move', item, to })

            const busy = !!item.operation || deleting === item.id
            const icon = <ListEnd className="size-3.5 text-muted-foreground" aria-hidden />
            const menuLabel = t('components.native-chat.savedQuestions.reorder', 'Reorder drafts')
            return (
              <li
                key={item.id}
                tabIndex={-1}
                className="group/queued relative px-2.5 py-1.5 outline-none"
              >
                <NativeChatQueuedMessageRowBody
                  text={queuedMessageCardLine(
                    { text: item.text, images },
                    nativeChatImageLabelCopy(t)
                  )}
                  previewMarkdownQuote
                  leading={
                    count < 2 ? (
                      icon
                    ) : (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            className="relative flex size-3.5 shrink-0 items-center justify-center rounded-sm outline-none after:absolute after:-inset-1 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label={menuLabel}
                            title={menuLabel}
                          >
                            {icon}
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                          <DropdownMenuItem
                            disabled={!index}
                            onSelect={() => move(rows[index - 1].id)}
                          >
                            <ArrowUp />
                            {t('components.native-chat.savedQuestions.up', 'Move up')}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={index === count - 1}
                            onSelect={() => move(rows[index + 1].id)}
                          >
                            <ArrowDown />
                            {t('components.native-chat.savedQuestions.down', 'Move down')}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )
                  }
                  images={images}
                  busy={busy}
                  deleting={deleting === item.id}
                  editDisabled={!!editor || !!queueEditing || failed}
                  onEdit={() => start(item)}
                  extraTool={
                    <QueuedMessageRowTool
                      label={t('components.native-chat.savedQuestions.fork', 'Discuss separately')}
                      disabled={busy || !!sending || !!editor || !!queueEditing || failed || !epoch}
                      blockedReason={stale ? reason : forkBlocked}
                      onClick={(event) => {
                        if (event.detail <= 1) {
                          void send(item, true)
                        }
                      }}
                    >
                      <NativeChatPendingIcon
                        pending={!!item.forking && sending === item.id}
                        className="size-3.5"
                      >
                        <GitFork className="size-3.5" />
                      </NativeChatPendingIcon>
                    </QueuedMessageRowTool>
                  }
                  onDelete={() => {
                    setDeleting(item.id)
                    refocusAfterQueueAction(
                      change({ kind: 'remove', item }).finally(() => setDeleting(undefined)),
                      ref.current,
                      focusComposer
                    )
                  }}
                  action={
                    <span
                      title={reason}
                      data-native-chat-typing-redirect-ignore="true"
                      className="inline-flex"
                      onMouseDown={(e) => e.preventDefault()}
                    >
                      <QueuedMessageSendButton
                        manual
                        sendNow={{
                          action: 'send',
                          label: t('components.native-chat.queuedMessages.send', 'Send'),
                          hint:
                            reason ??
                            t(
                              'components.native-chat.queuedMessages.sendHint',
                              'Send this message now'
                            )
                        }}
                        failure={null}
                        showsFailureGlyph={false}
                        showsShortcut={false}
                        sending={sending === item.id && !item.forking}
                        busy={busy}
                        held={!!reason || !!sending || !!editor || failed || !epoch}
                        onSend={() => void send(item)}
                      />
                    </span>
                  }
                />
                {stale ? <p className="px-2 pb-1">{reason}</p> : null}
                {checking && item.operation ? (
                  <DraftRecovery
                    key={item.operation}
                    operation={item.operation}
                    release={(operation) => void change({ kind: 'release', item, operation })}
                  />
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}

function DraftRecovery({
  operation,
  release
}: {
  operation: string
  release: (operation: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [idle, setIdle] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    // Each attempt gets a unique operation. Once idle it cannot start again.
    void waitForQuestionDelivery(operation, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) {
          setIdle(true)
        }
      })
      .catch(() => {
        // Unmounted or unable to establish that delivery stopped. Keep the claim.
      })
    return () => controller.abort()
  }, [operation])
  if (!idle) {
    return null
  }
  return (
    <div className="px-2 pb-1" role="status">
      {t('components.native-chat.savedQuestions.check', 'Check delivery before sending again.')}{' '}
      <Button variant="ghost-inset" size="xs" onClick={() => release(operation)}>
        {t('components.native-chat.savedQuestions.unlock', 'I checked. Keep as draft')}
      </Button>
    </div>
  )
}
