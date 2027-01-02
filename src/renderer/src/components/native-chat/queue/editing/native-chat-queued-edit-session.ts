import { useNativeChatPaneLifetimeEffect } from '../../pane/ownership/native-chat-pane-lifetime'
import type {
  QueuedEditLease,
  QueuedEditLeaseEnding,
  QueuedEditLeaseLoss
} from '#shared/native-chat/input/queued-messages/queued-message-edit-lease'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  queuedEditStanding,
  queuedMessageWithEdit
} from '#shared/native-chat/input/queued-messages/queued-message-edit'
import {
  nativeChatQueuedEditInput,
  nativeChatQueuedEditHeld,
  nativeChatQueuedEditReplacesMessage,
  handBackNativeChatQueuedEdit,
  type NativeChatQueuedEditDraft
} from './native-chat-queued-edit-draft'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { promptMarkersToImageReferences } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { nativeChatImageRowIds } from '../../composer/editor/native-chat-composer-image-references'
import { useCallback, useContext, useEffect } from 'react'
import {
  NativeChatViewTabContext,
  onNativeChatViewTabRelease,
  useNativeChatViewRef,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import { toast } from 'sonner'
import { queuedEditReturnedNotice, queuedEditTooLongReason } from './queued-message-edit-notices'
import { subscribeToNativeChatPendingAttachments } from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import {
  readNativeChatReplyTarget,
  subscribeToNativeChatReplyTarget
} from '@/store/native-chat/replies/native-chat-reply-target'
import { MAX_SKILL_REFS } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { QueuedMessageCard } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import type { StructuredAgentSessionWrite } from '../../session/structured/writes/use-structured-agent-session-mutate'

export type QueuedEditTransport = {
  target: RuntimeClientTarget
  sessionId: string
  /** The host advertises `agent-session.queued-message-edit.v1`; without it there is no Edit. */
  capable: boolean
  /** The host advertises `agent-session.queued-message-image-edit.v1`: Save may replace images. */
  imagesCapable?: boolean
  skillsCapable?: boolean
  reorderCapable?: boolean
  sendFingerprintCapable?: boolean
  write: StructuredAgentSessionWrite
}

export type QueuedMessageInlineEditor = {
  messageId: string
  targetAgent?: AgentSessionQueuedMessage['targetAgent']
  draftScopeKey: string
  text: string
  change: (text: string) => void
  acquiring: boolean
  saving: boolean
  canSave: boolean
  /** Why Save is disabled, when shortening the edit or removing its quote would enable it. */
  saveBlockedReason?: string
  imagesCapable: boolean
  save: () => void
  cancel: () => void
}

export type NativeChatQueuedEditAttempt = {
  phase: 'pending' | 'unknown'
  fingerprint: string
  expected: string
  body: AgentJournalMessageItem
  draft: NativeChatComposerDraft
  key: string
}
export function nativeChatQueuedEditSaving(edit: NativeChatQueuedEditSession): boolean {
  return edit.attempt?.phase === 'pending'
}

export type NativeChatQueuedEditSession = NativeChatQueuedEditDraft & {
  scope: string
  sessionId: string
  messageId: string
  targetAgent?: AgentSessionQueuedMessage['targetAgent']
  /** The body Save expects to replace; fixed for the edit, so a newer text is never overwritten. */
  baseFingerprint: string
  acquiring: boolean
  attempt?: NativeChatQueuedEditAttempt
  uncertain: boolean
  leaseLoss?: QueuedEditLeaseLoss
  closed: boolean
  pendingClose: boolean
  view: {
    messages: readonly AgentSessionQueuedMessage[] | null
    cards: readonly QueuedMessageCard[]
    submissions: readonly AgentJournalSubmission[]
    promptOpen: boolean
  }
  lease: QueuedEditLease
  /** The card's Delete as last admitted: a closed chat can admit none. */
  remove: () => Promise<void>
}

/** Ends an edit; its message may be sent again once `after` has settled. */
export type CloseNativeChatQueuedEdit = (
  edit?: NativeChatQueuedEditSession | null,
  after?: QueuedEditLeaseEnding
) => void

/**
 * The open edit, what its editor shows, and a pending reopen, kept with the chat tab: a view released mid-edit
 * returns with the edit still open and its lease still held, as the open edit's own state would in a store.
 */
export function useKeptNativeChatQueuedEdit() {
  const activeRef = useNativeChatViewRef<NativeChatQueuedEditSession | null>('queued-edit', null)
  const [shown, setShown] = useNativeChatViewState<NativeChatQueuedEditSession | null>(
    'queued-edit-shown',
    null
  )
  /** Save answered `changed`: the editor reopens on the newer text once this pane shows it. */
  const reopenRef = useNativeChatViewRef<{
    scope: string
    messageId: string
    stale: string
  } | null>('queued-edit-reopen', null)
  return { activeRef, shown, setShown, reopenRef }
}

// The tab-close hand-back of an edit whose view was released, by the kept edit ref it belongs to.
const keptQueuedEditRelease = new WeakMap<object, () => void>()

/**
 * Ends an edit, handing unsaved typing back to its chat; a Save in flight closes it once it settles. The queued message
 * goes once the chat box has all of it stored, or the agent would get the old text after the new one. It stays held
 * until then, and stays queued if it can't go. A released view stopped following the queue, so the host checks the
 * message is unchanged first.
 */
function windUpQueuedEdit(
  edit: NativeChatQueuedEditSession,
  close: CloseNativeChatQueuedEdit,
  viewReleased: boolean
): void {
  if (nativeChatQueuedEditSaving(edit)) {
    edit.pendingClose = true
    return
  }
  const replaces = nativeChatQueuedEditReplacesQueued(edit)
  const { moved, stored } = handBackNativeChatQueuedEdit(edit, { force: edit.uncertain, replaces })
  if (moved) {
    toast.error(queuedEditReturnedNotice())
  }
  const remove = replaces && stored ? edit.remove : undefined
  close(edit, viewReleased ? remove : remove?.())
}

/** Only the person's own message to this agent, unchanged since the edit began, that this edit still holds. */
function nativeChatQueuedEditReplacesQueued(edit: NativeChatQueuedEditSession): boolean {
  const { baseFingerprint, messageId, sessionId, view } = edit
  const card = view.cards.find((entry) => entry.messageId === messageId)
  // The chat box keeps neither who else wrote a message nor which other agent it was for.
  if (!card || card.from || card.itemOwner || card.typist || card.targetsOtherAgent) {
    return false
  }
  return (
    !edit.acquiring &&
    !edit.uncertain &&
    !edit.leaseLoss &&
    queuedEditStanding(view, sessionId, messageId, baseFingerprint) === 'holds' &&
    nativeChatQueuedEditReplacesMessage(edit)
  )
}

export function useNativeChatQueuedEditLifetime({
  scope,
  shownScope,
  active: activeRef,
  reopen: reopenRef,
  close,
  render
}: {
  scope: string
  shownScope: string | undefined
  active: { current: NativeChatQueuedEditSession | null }
  reopen: { current: { scope: string; messageId: string; stale: string } | null }
  close: CloseNativeChatQueuedEdit
  render: (edit: NativeChatQueuedEditSession | null) => void
}) {
  const viewTab = useContext(NativeChatViewTabContext)
  // On chat/host/composer changes, closing the tab or reload, hand unsaved typing back to its original chat. A view
  // released while its tab stays open leaves the edit open, kept with the tab, for the view that replaces it.
  useNativeChatPaneLifetimeEffect(
    useCallback(() => {
      const handOff = (viewReleased: boolean): void => {
        const edit = activeRef.current
        if (edit && edit.scope !== scope) {
          return
        }
        activeRef.current = null
        reopenRef.current = null
        if (edit) {
          windUpQueuedEdit(edit, close, viewReleased)
        }
      }
      const handOffOnPageHide = (): void => handOff(false)
      // A remount takes back an edit its released view left; one from another chat is handed back now.
      keptQueuedEditRelease.get(activeRef)?.()
      keptQueuedEditRelease.delete(activeRef)
      const kept = activeRef.current
      if (kept && kept.scope !== scope) {
        activeRef.current = null
        reopenRef.current = null
        windUpQueuedEdit(kept, close, true)
        // `close` skips an edit no longer active; the tab's shown editor belonged to it.
        render(null)
      }
      if (reopenRef.current && reopenRef.current.scope !== scope) {
        reopenRef.current = null
      }
      window.addEventListener('pagehide', handOffOnPageHide)
      return () => {
        window.removeEventListener('pagehide', handOffOnPageHide)
        // A reopen waiting on newer queue text is kept like an open edit.
        if (viewTab && (activeRef.current || reopenRef.current)) {
          keptQueuedEditRelease.set(
            activeRef,
            onNativeChatViewTabRelease(viewTab, () => handOff(true))
          )
        } else {
          handOff(false)
        }
      }
    }, [scope, close, render, activeRef, reopenRef, viewTab])
  )

  useEffect(() => {
    if (!shownScope) {
      return
    }
    const update = (): void => {
      if (activeRef.current) {
        render(activeRef.current)
      }
    }
    const unsubscribe = subscribeToNativeChatComposerDraft(shownScope, update)
    const unpending = subscribeToNativeChatPendingAttachments(shownScope, update)
    // Cancelling the card's reply changes what Save would store, and whether it fits.
    const unreply = subscribeToNativeChatReplyTarget(shownScope, update)
    return () => {
      unsubscribe()
      unpending()
      unreply()
    }
  }, [shownScope, render, activeRef])
}

export function changeNativeChatQueuedEditText(
  edit: NativeChatQueuedEditSession,
  text: string
): void {
  if (!edit.acquiring && !nativeChatQueuedEditSaving(edit)) {
    updateNativeChatComposerDraft(
      edit.scopeKey,
      {
        text: promptMarkersToImageReferences(text, nativeChatImageRowIds(edit.scopeKey)),
        document: undefined
      },
      'immediate'
    )
  }
}

export type StructuredQueuedEditArgs = {
  transport: QueuedEditTransport
  /** The host's published cards, for each card's full body. */
  messages: readonly AgentSessionQueuedMessage[] | null
  /** The cards this pane shows; a card that leaves them has left the queue. */
  cards: readonly QueuedMessageCard[]
  submissions: readonly AgentJournalSubmission[]
  composerScopeKey: string | undefined
  /** A question or approval holds the chat box's place. */
  promptOpen: boolean
  /** The card's own Delete, which saving an emptied message runs. */
  remove: (messageId: string) => Promise<void>
  /** The same Delete, admitted now to run later, when the chat may be closed. */
  admitRemove: (messageId: string) => () => Promise<void>
}

export function nativeChatQueuedEditEditor(
  shown: NativeChatQueuedEditSession | null,
  scope: string,
  imagesCapable: boolean,
  skillsCapable: boolean,
  save: () => void,
  cancel: () => void
): QueuedMessageInlineEditor | undefined {
  const input = shown && nativeChatQueuedEditInput(shown, imagesCapable, skillsCapable)
  const typed = shown && input && queuedMessageWithEdit(shown.body, input)
  // Too many skills is reported as too large too; only length is fixed by shortening.
  const tooLong =
    typed &&
    !typed.ok &&
    typed.reason === 'too-large' &&
    (input?.skills?.length ?? 0) <= MAX_SKILL_REFS
  const editor: QueuedMessageInlineEditor | undefined =
    shown && typed && shown.scope === scope
      ? {
          messageId: shown.messageId,
          targetAgent: shown.targetAgent,
          draftScopeKey: shown.scopeKey,
          text: readNativeChatComposerDraft(shown.scopeKey).text,
          change: (text) => changeNativeChatQueuedEditText(shown, text),
          imagesCapable,
          acquiring: shown.acquiring,
          saving: nativeChatQueuedEditSaving(shown),
          canSave:
            (typed.ok || typed.reason === 'empty') &&
            !nativeChatQueuedEditHeld(shown, imagesCapable),
          ...(tooLong
            ? {
                saveBlockedReason: queuedEditTooLongReason(
                  readNativeChatReplyTarget(shown.scopeKey) !== null
                )
              }
            : {}),
          save,
          cancel
        }
      : undefined
  return editor
}
