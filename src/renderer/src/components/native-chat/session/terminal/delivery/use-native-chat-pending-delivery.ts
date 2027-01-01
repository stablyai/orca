import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import {
  clearNativeChatPtyAnnotationRetry,
  restoreNativeChatPtyAnnotationMessage
} from '@/store/native-chat/annotations/native-chat-pty-annotation-retry'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { returnMessageToComposer } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-hand-back'
import { chatWorkspaceByTabId } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  prunePendingSends,
  rejectNativeChatPendingSend,
  releaseEmptyTranscriptClaims,
  retireOutsideSends,
  visibleNativeChatPendingSends,
  type NativeChatPendingSend
} from '#shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import {
  appendPendingSendCache,
  nextNativeChatPendingSendId,
  readPendingSendCache,
  subscribePendingSendCache,
  writePendingSendCache
} from '@/store/native-chat/pending-sends/native-chat-pending-send-cache'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import {
  isNativeChatTranscriptUnsettled,
  type ReadState
} from '../read/native-chat-live-session-contract'

/** Wait for transcript evidence after lost write acknowledgment; mobile uses the same hold. */
const NATIVE_CHAT_UNCONFIRMED_SEND_HOLD_MS = 20_000

function holdStartedAt(entry: NativeChatPendingSend): number | undefined {
  return entry.delivery || entry.unanswered?.shown
    ? undefined
    : (entry.writeUnconfirmedAt ?? entry.unanswered?.since)
}

/** One shared value, so a rebuilt map re-renders no row still sending. */
const PENDING_DELIVERY_SENDING: NativeChatDeliveryNotice = { sending: true }
const NO_NOTICES: ReadonlyMap<string, NativeChatDeliveryNotice> = new Map()

/** Marks a send unconfirmed once its hold has passed without a transcript row. */
function useUnconfirmedSendHold(args: {
  pending: NativeChatPendingSend[]
  messages: NativeChatMessage[]
  sessionId: string | null
  save: (update: (entries: NativeChatPendingSend[]) => NativeChatPendingSend[]) => void
}): void {
  const { pending, messages, sessionId, save } = args
  // Only lost acknowledgments trigger uncertainty; acknowledged/queued sends wait for their transcript row.
  const nextHoldDeadline = useMemo(() => {
    const visible = new Set(visibleNativeChatPendingSends(pending, messages))
    const deadlines = pending.flatMap((entry) => {
      const since = holdStartedAt(entry)
      // A landed send can never be due; its past deadline would block later notices.
      return since === undefined || (entry.unanswered && !visible.has(entry))
        ? []
        : [since + NATIVE_CHAT_UNCONFIRMED_SEND_HOLD_MS]
    })
    return deadlines.length > 0 ? Math.min(...deadlines) : null
  }, [pending, messages])
  useEffect(() => {
    if (nextHoldDeadline === null) {
      return
    }
    const timer = setTimeout(
      () => {
        const now = Date.now()
        save((entries) => {
          // Other writes may already own a matching transcript row.
          const visible = visibleNativeChatPendingSends(
            releaseEmptyTranscriptClaims(entries, sessionId),
            messages
          )
          const due = new Set(
            visible
              .filter(
                (entry) =>
                  (holdStartedAt(entry) ?? Infinity) + NATIVE_CHAT_UNCONFIRMED_SEND_HOLD_MS <= now
              )
              .map((entry) => entry.id)
          )
          if (due.size === 0) {
            return entries
          }
          return entries.map((entry) =>
            !due.has(entry.id)
              ? entry
              : entry.unanswered
                ? { ...entry, unanswered: { ...entry.unanswered, shown: true as const } }
                : { ...entry, delivery: 'unconfirmed' as const }
          )
        })
      },
      Math.max(0, nextHoldDeadline - Date.now())
    )
    return () => clearTimeout(timer)
  }, [nextHoldDeadline, messages, save, sessionId])
}

/** Says "couldn't confirm" for a send a card cut off, on its own clock: matching never reads this mark. */
function useMayHaveArrivedHold(
  pending: NativeChatPendingSend[],
  save: (update: (entries: NativeChatPendingSend[]) => NativeChatPendingSend[]) => void
): void {
  const deadline = useMemo(() => {
    // Hidden entries age too: /clear can bring their echo back without a new message.
    const waiting = pending.flatMap(({ mayHaveArrived }) =>
      mayHaveArrived && !mayHaveArrived.shown ? [mayHaveArrived.since] : []
    )
    return waiting.length > 0 ? Math.min(...waiting) + NATIVE_CHAT_UNCONFIRMED_SEND_HOLD_MS : null
  }, [pending])
  useEffect(() => {
    if (deadline === null) {
      return
    }
    const timer = setTimeout(
      () => {
        // A timer may fire a moment early.
        const due = Math.max(Date.now(), deadline) - NATIVE_CHAT_UNCONFIRMED_SEND_HOLD_MS
        save((entries) =>
          entries.map((entry) =>
            entry.mayHaveArrived && entry.mayHaveArrived.since <= due
              ? { ...entry, mayHaveArrived: { ...entry.mayHaveArrived, shown: true as const } }
              : entry
          )
        )
      },
      Math.max(0, deadline - Date.now())
    )
    return () => clearTimeout(timer)
  }, [deadline, save])
}

/** What the terminal's answer, or its absence, writes on a pending send. */
function usePendingSendMarks(
  save: (update: (entries: NativeChatPendingSend[]) => NativeChatPendingSend[]) => void
) {
  const reject = useCallback(
    (id: string) =>
      save((entries) => {
        const rejected = rejectNativeChatPendingSend(entries, id)
        return rejected.some((entry) => entry.id === id && entry.mayHaveArrived)
          ? rejected.map((entry) =>
              entry.id === id ? { ...entry, mayHaveArrived: undefined } : entry
            )
          : rejected
      }),
    [save]
  )
  const rejectUncertain = useCallback(
    (id: string) =>
      save((entries) =>
        rejectNativeChatPendingSend(entries, id).map((entry) =>
          // A retry's own outcome settles it, without buttons: its row may still arrive.
          entry.id === id && !entry.recovery
            ? { ...entry, mayHaveArrived: { since: Date.now() } }
            : entry
        )
      ),
    [save]
  )
  const holdUnconfirmed = useCallback(
    (id: string, showNotice: boolean) => {
      const since = Date.now()
      save((entries) =>
        entries.map((entry) =>
          entry.id === id &&
          (!entry.delivery || entry.recovery) &&
          entry.writeUnconfirmedAt === undefined
            ? {
                ...entry,
                delivery: undefined,
                writeUnconfirmedAt: since,
                ...(showNotice ? { unanswered: { since } } : {})
              }
            : entry
        )
      )
    },
    [save]
  )
  const holdUnanswered = useCallback(
    (id: string) =>
      save((entries) =>
        entries.some((entry) => entry.id === id)
          ? entries.map((entry) =>
              entry.id === id ? { ...entry, unanswered: { since: Date.now() } } : entry
            )
          : entries
      ),
    [save]
  )
  return { reject, rejectUncertain, holdUnconfirmed, holdUnanswered }
}

/** Keep optimistic PTY echoes and definite transport outcomes until reconciliation. */
export function useNativeChatPendingDelivery(args: {
  paneKey: string
  terminalTabId: string
  agent: AgentType
  composerRef?: { current: NativeChatComposerHandle | null }
  workingEpoch?: number | null
  turnEpoch: number | null
  /** `readPhase` 'ready' with a `sessionId` means an empty `messages` was a real read. */
  session: {
    messages: NativeChatMessage[]
    hasMore: boolean
    readPhase?: ReadState['phase']
    sessionId?: string | null
  }
}) {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const { paneKey, terminalTabId, agent, composerRef, workingEpoch, turnEpoch } = args
  const { messages, hasMore, readPhase } = args.session
  const sessionId = args.session.sessionId ?? null
  // Without a sessionId, ready is an unread placeholder.
  const readEmptySessionId = readPhase === 'ready' && messages.length === 0 ? sessionId : null
  const historyUnread =
    messages.length === 0 && readPhase !== undefined && isNativeChatTranscriptUnsettled(readPhase)
  const scope = useMemo(() => ({ paneKey, agent }), [paneKey, agent])
  const cachedPending = useSyncExternalStore(subscribePendingSendCache, () =>
    readPendingSendCache(scope)
  )
  const pending = useMemo(() => {
    const entries = releaseEmptyTranscriptClaims(cachedPending, sessionId)
    // Before the first read, an outside send may already have its row; it stays cached until then.
    return historyUnread
      ? entries.filter((entry) => !entry.outsideChat)
      : retireOutsideSends(entries, messages, turnEpoch, hasMore)
  }, [cachedPending, sessionId, historyUnread, messages, turnEpoch, hasMore])
  const save = useCallback(
    (update: (entries: NativeChatPendingSend[]) => NativeChatPendingSend[]) => {
      const current = readPendingSendCache(scope)
      const next = update(current)
      // Stream pruning runs frequently; no-op updates must not rerender the list.
      if (next !== current) {
        writePendingSendCache(scope, next)
      }
    },
    [scope]
  )
  useEffect(() => {
    save((entries) => {
      const pruned = prunePendingSends(releaseEmptyTranscriptClaims(entries, sessionId), messages)
      return historyUnread ? pruned : retireOutsideSends(pruned, messages, turnEpoch, hasMore)
    })
  }, [messages, hasMore, historyUnread, save, sessionId, turnEpoch])
  const record = useCallback(
    (text: string, imagePaths?: string[], recovery = false) => {
      const sentAt = Date.now()
      const boundary = messages.at(-1)
      const entry: NativeChatPendingSend = {
        id: nextNativeChatPendingSendId(sentAt),
        text,
        ...(recovery ? { recovery: true } : {}),
        sentAt,
        ...(workingEpoch !== undefined ? { queuedDuringWorkingEpoch: workingEpoch } : {}),
        afterMessageId: boundary?.id ?? null,
        afterMessageTimestamp: boundary?.timestamp ?? null,
        ...(readEmptySessionId ? { afterEmptyTranscriptSessionId: readEmptySessionId } : {}),
        ...(imagePaths ? { imagePaths } : {})
      }
      appendPendingSendCache(scope, entry)
      return entry.id
    },
    [messages, readEmptySessionId, scope, workingEpoch]
  )
  const cancel = useCallback(
    (id: string, discard = false) => {
      if (discard) {
        clearNativeChatPtyAnnotationRetry(id)
      }
      save((entries) => entries.filter((entry) => entry.id !== id || (entry.recovery && !discard)))
    },
    [save]
  )
  const returnToDraft = useCallback(
    (entry: NativeChatPendingSend) =>
      returnMessageToComposer(paneKey, `pending-${entry.id}`, [
        { type: 'text', text: restoreNativeChatPtyAnnotationMessage(entry.id, entry.text) },
        ...(entry.imagePaths ?? []).map((path) => ({ type: 'image-ref' as const, path }))
      ]),
    [paneKey]
  )
  const returnToComposer = useCallback(
    (id: string) => {
      const entry = readPendingSendCache(scope).find((candidate) => candidate.id === id)
      // Closing the tab already deleted its draft; a late return would leave one no chat can open.
      if (entry && chatWorkspaceByTabId(useAppStore.getState().tabsByWorktree, terminalTabId)) {
        returnToDraft(entry)
      }
      cancel(id, true)
    },
    [cancel, returnToDraft, scope, terminalTabId]
  )
  const { reject, rejectUncertain, holdUnconfirmed, holdUnanswered } = usePendingSendMarks(save)
  // Stop keeps failed writes and those Claude reported as uncertain: their bubbles may hold the only message copy.
  const clear = useCallback(
    () =>
      save((entries) =>
        entries.filter(
          (entry) => entry.delivery || entry.recovery || entry.writeUnconfirmedAt !== undefined
        )
      ),
    [save]
  )

  useUnconfirmedSendHold({ pending, messages, sessionId, save })
  useMayHaveArrivedHold(pending, save)

  const notices = useMemo(() => {
    if (!pending.some((entry) => entry.delivery !== 'unconfirmed' || entry.mayHaveArrived)) {
      return NO_NOTICES
    }
    const result = new Map<string, NativeChatDeliveryNotice>()
    const unconfirmedText = t(
      'components.native-chat.failureWords.unconfirmed',
      "Couldn't confirm whether this was sent. It hasn't been resent."
    )
    for (const entry of pending) {
      // In flight: the transcript works the chat from Send, as for structured chats.
      if (
        entry.delivery === undefined &&
        !entry.recovery &&
        !entry.unanswered?.shown &&
        entry.writeUnconfirmedAt === undefined
      ) {
        result.set(`pending:${entry.id}`, PENDING_DELIVERY_SENDING)
      }
      if (entry.unanswered?.shown && !entry.delivery) {
        // No buttons: its row may still arrive, and would then retire a later message with the same text.
        result.set(`pending:${entry.id}`, {
          text: unconfirmedText
        })
      }
      if (entry.delivery !== 'rejected' && !entry.mayHaveArrived) {
        continue
      }
      if (entry.mayHaveArrived && !entry.mayHaveArrived.shown) {
        result.set(`pending:${entry.id}`, PENDING_DELIVERY_SENDING)
        continue
      }
      result.set(`pending:${entry.id}`, {
        text: entry.mayHaveArrived
          ? unconfirmedText
          : t('components.native-chat.messageNotSent', 'Message not sent'),
        // No Send when the agent may already have it.
        ...(composerRef && !entry.mayHaveArrived
          ? {
              onSend: () => {
                if (composerRef.current?.resend?.(entry.text, entry.imagePaths, entry.id)) {
                  cancel(entry.id, true)
                }
              }
            }
          : {}),
        onEdit: () => {
          if (returnToDraft(entry)) {
            cancel(entry.id, true)
          }
        },
        onDismiss: () => cancel(entry.id, true)
      })
    }
    return result
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
  }, [pending, cancel, returnToDraft, composerRef, languageRevision, t])
  return {
    pending,
    record,
    cancel,
    reject,
    rejectUncertain,
    returnToComposer,
    holdUnconfirmed,
    holdUnanswered,
    clear,
    notices
  }
}

export function useNativeChatOptimisticSend(
  record: ReturnType<typeof useNativeChatPendingDelivery>['record'],
  setWorkingInterrupted: (value: boolean) => void
) {
  return useCallback(
    (...input: Parameters<typeof record>) => {
      setWorkingInterrupted(false)
      return record(...input)
    },
    [record, setWorkingInterrupted]
  )
}
