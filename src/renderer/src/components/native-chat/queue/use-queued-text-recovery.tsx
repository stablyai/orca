import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject
} from 'react'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { runWithFinally } from '@/lib/run-with-finally'
import { useTranslate } from '@/i18n/use-translate'
import {
  nativeChatPendingAttachmentSnapshot,
  subscribeToNativeChatPendingAttachments
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import { areNativeChatComposerDraftsLoaded } from '@/store/native-chat/drafts/native-chat-composer-draft-listing'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { hasNativeChatStagedFiles } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { onPaneDraftsLoaded } from '@/store/native-chat/drafts/native-chat-pane-draft-moves'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import {
  readNativeChatReplyTarget,
  subscribeToNativeChatReplyTarget
} from '@/store/native-chat/replies/native-chat-reply-target'
import { stripNativeChatAddedText } from '../composer/controls/native-chat-hidden-characters'
import {
  useNativeChatViewRef,
  useNativeChatViewState
} from '../pane/ownership/native-chat-view-memory'
import { QueuedMessageRowTool } from './NativeChatQueuedMessageRowTools'

export type QueueRecoveryTarget = {
  composerRef: RefObject<NativeChatComposerHandle | null>
  composerReady: boolean
  draftScopeKey: string
  host: string
  conversation: string
  floor: number
  clearing: boolean
  current: boolean
}

type Deletion = {
  id: number
  text: string
  expiresAt: number
}

const RECOVERY_MS = 15_000

export function useQueuedTextRecovery(
  target: QueueRecoveryTarget | undefined,
  blocked: boolean,
  editing: boolean
) {
  const [deleted, setDeleted] = useNativeChatViewState<Deletion | null>('queue-deleted', null)
  const orderRef = useNativeChatViewRef('queue-delete-order', { issued: 0, latest: 0 })
  const owner = target && JSON.stringify([target.host, target.draftScopeKey])
  const context = target?.current ? JSON.stringify([target.conversation, target.floor]) : undefined
  const invalid = blocked || target?.clearing || !target
  const scopeRef = useNativeChatViewRef<{ owner: string; context?: string } | null>(
    'queue-delete-scope',
    null
  )

  useLayoutEffect(() => {
    const previous = scopeRef.current
    if (!previous) {
      return
    }
    if (
      invalid ||
      previous.owner !== owner ||
      (context !== undefined && previous.context !== context)
    ) {
      scopeRef.current = null
      setDeleted(null)
    }
  }, [invalid, owner, context, scopeRef, setDeleted])

  const captureDeletion = () => {
    if (invalid || !owner || !context) {
      return
    }
    if (!scopeRef.current) {
      scopeRef.current = { owner, context }
    }
    const visit = scopeRef.current
    const id = ++orderRef.current.issued
    return (text: string) => {
      // 최근 성공 순번은 복원하거나 닫은 뒤에도 남겨 이전 응답을 무시한다.
      if (visit !== scopeRef.current || id <= orderRef.current.latest) {
        return
      }
      orderRef.current.latest = id
      setDeleted({ id, text, expiresAt: Date.now() + RECOVERY_MS })
      setTimeout(() => setDeleted((value) => (value?.id === id ? null : value)), RECOVERY_MS)
    }
  }

  const notice =
    deleted && target?.current && !invalid ? (
      <QueueRecoveryNotice
        key={deleted.id}
        deleted={deleted}
        target={target}
        editing={editing}
        dismiss={() => setDeleted((value) => (value === deleted ? null : value))}
      />
    ) : null
  return { captureDeletion, notice }
}

function emptyDraft(scope: string): boolean {
  const draft = readNativeChatComposerDraft(scope)
  return (
    areNativeChatComposerDraftsLoaded() &&
    draft.text === '' &&
    !draft.images.length &&
    !draft.pastedTextFiles &&
    !readNativeChatReplyTarget(scope) &&
    !nativeChatPendingAttachmentSnapshot(scope).length &&
    !hasNativeChatStagedFiles(scope)
  )
}

function QueueRecoveryNotice({
  deleted,
  target,
  editing,
  dismiss
}: {
  deleted: Deletion
  target: QueueRecoveryTarget
  editing: boolean
  dismiss: () => void
}) {
  const t = useTranslate()
  const { composerRef, draftScopeKey: scope } = target
  const subscribe = useCallback(
    (notify: () => void) => {
      const draft = subscribeToNativeChatComposerDraft(scope, notify)
      const attachments = subscribeToNativeChatPendingAttachments(scope, notify)
      const reply = subscribeToNativeChatReplyTarget(scope, notify)
      const loaded = onPaneDraftsLoaded(notify)
      return () => {
        draft()
        attachments()
        reply()
        loaded()
      }
    },
    [scope]
  )
  const empty = useSyncExternalStore(subscribe, () => emptyDraft(scope))
  const [copyOnly, setCopyOnly] = useState(false)
  const restore = target.composerReady && !editing && empty && !copyOnly
  const [copying, setCopying] = useState(false)
  const busy = useRef(false)

  const recover = async () => {
    if (busy.current || Date.now() >= deleted.expiresAt) {
      return
    }
    if (restore) {
      const composer = composerRef.current
      if (!composer?.canRestoreText?.() || !emptyDraft(scope)) {
        setCopyOnly(true)
        return
      }
      const text = stripNativeChatAddedText(scope, deleted.text)
      if (
        !text ||
        !composer.insertTypedText(text) ||
        readNativeChatComposerDraft(scope).text !== text
      ) {
        setCopyOnly(true)
        toast.error(
          t(
            'components.native-chat.queuedMessages.restoreFailed',
            'Could not restore the queued message.'
          )
        )
        return
      }
      dismiss()
      composer.focus({ caretAtEnd: true })
      return
    }
    busy.current = true
    setCopying(true)
    try {
      await runWithFinally(
        () => window.api.ui.writeClipboardText(deleted.text),
        () => {
          busy.current = false
          setCopying(false)
        }
      )
      dismiss()
    } catch {
      toast.error(
        t('components.native-chat.queuedMessages.copyFailed', 'Could not copy the queued message.')
      )
    }
  }

  return (
    <div
      data-composer-tray-row=""
      className="flex items-center gap-1 px-1.5 py-1 text-xs text-muted-foreground"
    >
      <span
        className="min-w-0 flex-1"
        title={t(
          'components.native-chat.queuedMessages.deletedHint',
          'Text as it appeared when you clicked Delete'
        )}
      >
        {t('components.native-chat.queuedMessages.deleted', 'Queued message deleted')}
      </span>
      <Button
        type="button"
        variant="chat-tool"
        size="xs"
        className="shrink-0"
        disabled={copying}
        onMouseDown={(event) => event.preventDefault()}
        onClick={recover}
      >
        {restore
          ? t('components.native-chat.queuedMessages.restoreDraft', 'Restore to draft')
          : t('components.native-chat.queuedMessages.copyText', 'Copy text')}
      </Button>
      <QueuedMessageRowTool
        label={t('components.native-chat.queuedMessages.dismissRecovery', 'Dismiss recovery')}
        disabled={false}
        onClick={dismiss}
      >
        <X className="size-3.5" />
      </QueuedMessageRowTool>
    </div>
  )
}
