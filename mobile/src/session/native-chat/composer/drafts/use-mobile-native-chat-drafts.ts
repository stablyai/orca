import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import {
  findLandedImagePreviewEchoes,
  mergeSentImagePreviews,
  migrateImagePreviewMessageIds
} from './mobile-native-chat-draft-reconcile'
import {
  normalizeImageTranscriptMessages,
  normalizeNativeChatUserText as normalizeReconcileText
} from '../../../../../../src/shared/native-chat/transcript/images/native-chat-image-transcript-markers'
import { useMobileNativeChatUnconfirmedSends } from '../delivery/use-mobile-native-chat-unconfirmed-sends'
import {
  appendMobileNativeChatPending,
  combineMobileNativeChatPending,
  mergeWaitingSessionPending,
  removeWaitingSessionPending,
  retireLandedMobileNativeChatPending,
  matchMobileNativeChatPending,
  refuseMobileNativeChatPending,
  withdrawMobileNativeChatPending,
  type MobileNativeChatPendingMessage,
  type MobileNativeChatSendOrigin
} from '../../transcript/sending/mobile-native-chat-pending-echo'
import type { MobileNativeChatOwnInputs } from '../delivery/mobile-native-chat-send'
import { settleMobileNativeChatInFlightSend } from '../delivery/mobile-native-chat-in-flight-sends'
import { mobileNativeChatScopeKey } from '../../conversation/mobile-native-chat-scope-key'
import { mobileNativeChatDraftDestination } from './mobile-native-chat-draft-inputs'
import { useMobileNativeChatLaunchDraftSeed } from './use-mobile-native-chat-launch-draft-seed'
import type { MobileNativeChatLaunchDraftSeed } from './use-mobile-native-chat-launch-draft-seed'
import {
  clearMobileNativeChatDraftForSend,
  editMobileNativeChatDraft,
  readMobileNativeChatDraftEditGeneration,
  returnMobileNativeChatInFlightSend,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'
import {
  readMobileNativeChatBoxQuestion,
  shownMobileNativeChatDraft
} from './mobile-native-chat-draft-table'
import { loadMobileNativeChatDrafts } from './mobile-native-chat-draft-persistence'

const NO_PENDING_MESSAGES: MobileNativeChatPendingMessage[] = []
const NO_IMAGE_PREVIEWS: Record<string, string[]> = {}
const NO_SEND_ERROR = (): void => {}

export function useMobileNativeChatDrafts(args: {
  hostId: string
  worktreeId: string
  tabId: string | null
  sessionId: string | null
  messages: readonly NativeChatMessage[]
  launchDraft?: string | null
  launchDraftCreatedAt?: number | null
  // Off-chat launch-draft effects hold state rather than reading retraction.
  chatActive?: boolean
  // Unsettled or previous-tab history cannot decline/retire the launch seed.
  transcriptLoading?: boolean
  // Only settled own-session history makes an empty list a real send boundary.
  transcriptSettled: boolean
  connected?: boolean
  onSendError?: (message: string) => void
}): {
  // Subscribe where the text is drawn; a subscriber here redraws the session screen per keystroke.
  draftKey: string | null
  setComposerText: Dispatch<SetStateAction<string>>
  appendComposerText: (text: string) => boolean
  getComposerEditGeneration: () => number
  pending: MobileNativeChatPendingMessage[]
  imagePreviewsByMessageId: Record<string, string[]>
  captureSendOrigin: (text: string, sentAt?: number) => MobileNativeChatSendOrigin | null
  // Retain parked TUI text for sizing pre-clear: one Ctrl+U removes only one logical line.
  readSeededLaunchDraft: () => string | null
  readSeededLaunchDraftSeed: () => MobileNativeChatLaunchDraftSeed | null
  clearDraftForSend: (origin: MobileNativeChatSendOrigin, text: string) => void
  restoreRejectedDraft: (
    origin: MobileNativeChatSendOrigin,
    text: string,
    options?: { preserveConversationCommands?: boolean }
  ) => void
  /** Draws the message as it is sent, under the id it keeps. */
  showSend: (
    id: string,
    origin: MobileNativeChatSendOrigin,
    text: string,
    images?: string[]
  ) => void
  /** Leaves a refused message in the chat; its saved copy keeps the words until it is sent or returned. */
  refuseSend: (id: string, resend: MobileNativeChatOwnInputs) => void
  withdrawSend: (id: string) => void
  holdUnconfirmedSend: (
    origin: MobileNativeChatSendOrigin,
    text: string,
    onUnconfirmed: () => void,
    inFlightId?: string | null
  ) => void
} {
  const {
    hostId,
    worktreeId,
    tabId,
    sessionId,
    messages,
    launchDraft,
    launchDraftCreatedAt,
    chatActive = true,
    transcriptLoading,
    transcriptSettled,
    connected = true,
    onSendError = NO_SEND_ERROR
  } = args
  const draftKey = mobileNativeChatScopeKey(hostId, worktreeId, tabId)
  const pendingKey = draftKey && sessionId ? `${draftKey}\0${sessionId}` : null
  const [pendingBySession, setPendingBySession] = useState<
    Record<string, MobileNativeChatPendingMessage[]>
  >({})
  const [pendingWaitingForSession, setPendingWaitingForSession] = useState<
    Record<string, MobileNativeChatPendingMessage[]>
  >({})
  const [imagePreviewsBySession, setImagePreviewsBySession] = useState<
    Record<string, Record<string, string[]>>
  >({})
  const drewSendRef = useRef(false)
  // Null once the chat has closed.
  const refusedRef = useRef<Set<string> | null>(null)
  const composerEditGenerationRef = useRef(0)
  const getComposerEditGeneration = useCallback(() => composerEditGenerationRef.current, [])
  const messagesRef = useRef(messages)
  useLayoutEffect(() => {
    messagesRef.current = messages
  }, [messages])

  useEffect(() => {
    void loadMobileNativeChatDrafts(hostId, worktreeId)
  }, [hostId, worktreeId])

  const { readSeededLaunchDraft, readSeededLaunchDraftSeed } = useMobileNativeChatLaunchDraftSeed({
    draftKey,
    messages,
    launchDraft,
    launchDraftCreatedAt,
    chatActive,
    transcriptLoading,
    setDraftText: setMobileNativeChatDraftText
  })

  const setComposerText: Dispatch<SetStateAction<string>> = useCallback(
    (value) => {
      if (!draftKey) {
        return
      }
      composerEditGenerationRef.current += 1
      editMobileNativeChatDraft(draftKey, value)
    },
    [draftKey]
  )
  const appendComposerText = useCallback(
    (text: string): boolean => {
      if (!draftKey || text.length === 0) {
        return false
      }
      composerEditGenerationRef.current += 1
      editMobileNativeChatDraft(draftKey, (current) =>
        current.length === 0 ? text : `${current}\n${text}`
      )
      return true
    },
    [draftKey]
  )

  const captureSendOrigin = useCallback(
    (text: string, sentAt = Date.now()) => {
      if (!draftKey) {
        return null
      }
      // Echoes match against image-folded rows, so the boundary must be a row that survives the fold.
      const tail = normalizeImageTranscriptMessages(messagesRef.current).at(-1)
      return {
        draftKey,
        draftDestination: mobileNativeChatDraftDestination(draftKey),
        draftEditGeneration: readMobileNativeChatDraftEditGeneration(draftKey),
        draftQuestion: readMobileNativeChatBoxQuestion(draftKey),
        pendingKey,
        normalizedText: normalizeReconcileText(text),
        boundary: {
          afterMessageId: tail?.id ?? null,
          afterMessageTimestamp: tail?.timestamp ?? null,
          ...(transcriptSettled && !tail && sessionId
            ? { afterEmptyTranscriptSessionId: sessionId }
            : {})
        },
        sentAt
      }
    },
    [draftKey, pendingKey, sessionId, transcriptSettled]
  )

  // Clear at send time because slow/lost acknowledgements must not leave delivered text in the composer; restore only on rejection.
  const clearDraftForSend = useCallback((origin: MobileNativeChatSendOrigin, text: string) => {
    const { draftDestination, draftEditGeneration, draftQuestion } = origin
    clearMobileNativeChatDraftForSend(draftDestination, draftEditGeneration, text, draftQuestion)
  }, [])

  const restoreRejectedDraft = useCallback(
    (
      origin: MobileNativeChatSendOrigin,
      text: string,
      options?: { preserveConversationCommands?: boolean }
    ) => {
      setMobileNativeChatDraftText(
        origin.draftDestination,
        (current) => appendReturnedDraftText(current, text, options),
        'set',
        shownMobileNativeChatDraft(origin.draftKey, origin.draftQuestion)
      )
    },
    []
  )

  const showSend = useCallback(
    (id: string, origin: MobileNativeChatSendOrigin, text: string, images?: string[]) => {
      drewSendRef.current = true
      refusedRef.current?.delete(id)
      const key = origin.pendingKey
      if (key) {
        setPendingBySession((previous) =>
          appendMobileNativeChatPending(previous, key, id, origin, text, images)
        )
      } else {
        setPendingWaitingForSession((previous) =>
          appendMobileNativeChatPending(previous, origin.draftKey, id, origin, text, images)
        )
      }
    },
    []
  )
  const refuseSend = useCallback((id: string, resend: MobileNativeChatOwnInputs) => {
    if (!refusedRef.current) {
      returnMobileNativeChatInFlightSend(id)
      return
    }
    refusedRef.current.add(id)
    const refuse = (previous: Record<string, MobileNativeChatPendingMessage[]>) =>
      refuseMobileNativeChatPending(previous, id, resend)
    setPendingBySession(refuse)
    setPendingWaitingForSession(refuse)
  }, [])
  const withdrawSend = useCallback((id: string) => {
    refusedRef.current?.delete(id)
    const withdraw = (previous: Record<string, MobileNativeChatPendingMessage[]>) =>
      withdrawMobileNativeChatPending(previous, id)
    setPendingBySession(withdraw)
    setPendingWaitingForSession(withdraw)
  }, [])
  // The chat closes with its unsent messages still in it: their words wait in the box.
  useEffect(() => {
    const refused = new Set<string>()
    refusedRef.current = refused
    return () => {
      refusedRef.current = null
      refused.forEach((id) => returnMobileNativeChatInFlightSend(id))
    }
  }, [])

  const { holdUnconfirmedSend } = useMobileNativeChatUnconfirmedSends({
    draftKey,
    pendingKey,
    messages,
    connected,
    transcriptReady: chatActive && transcriptSettled,
    onSendError
  })

  const waitingForSession = draftKey
    ? (pendingWaitingForSession[draftKey] ?? NO_PENDING_MESSAGES)
    : NO_PENDING_MESSAGES
  useEffect(() => {
    if (!draftKey || !pendingKey || !sessionId || waitingForSession.length === 0) {
      return
    }
    const movedIds = new Set(waitingForSession.map((item) => item.id))
    setPendingBySession((state) =>
      mergeWaitingSessionPending(state, pendingKey, waitingForSession, sessionId)
    )
    setPendingWaitingForSession((previous) =>
      removeWaitingSessionPending(previous, draftKey, movedIds)
    )
  }, [draftKey, pendingKey, sessionId, waitingForSession])

  const sessionPending = pendingKey
    ? (pendingBySession[pendingKey] ?? NO_PENDING_MESSAGES)
    : NO_PENDING_MESSAGES
  const pending = combineMobileNativeChatPending(sessionPending, waitingForSession)
  // Desktop matches echoes against image-normalized rows; a photo's source row folds into its caption.
  const hasPending = pending.length > 0
  const echoRows = useMemo(
    () => (hasPending ? normalizeImageTranscriptMessages(messages) : messages),
    [hasPending, messages]
  )
  const { visiblePending, matches } = useMemo(
    () => matchMobileNativeChatPending(echoRows, pending),
    [echoRows, pending]
  )
  useEffect(() => {
    // Hydrating rows may belong to another tab. Bind previews and prune their echoes on the same read.
    if (!pendingKey || !drewSendRef.current || !transcriptSettled) {
      return
    }
    setImagePreviewsBySession((previous) =>
      migrateImagePreviewMessageIds(previous, pendingKey, messages)
    )
    if (pending.length === 0) {
      return
    }
    // A prompt can cut a write off after its Enter landed: the row says it was sent after all.
    for (const match of matches) {
      const { id } = pending[match.index]!
      if (match.retired && refusedRef.current?.delete(id)) {
        settleMobileNativeChatInFlightSend(id)
      }
    }
    const previews = findLandedImagePreviewEchoes({ messages, echoRows, pending, matches })
    const landedImagePendingIds = new Set(previews.map((preview) => preview.pendingId))
    if (previews.length > 0) {
      setImagePreviewsBySession((previous) =>
        mergeSentImagePreviews(previous, pendingKey, previews)
      )
    }
    setPendingBySession((previous) =>
      retireLandedMobileNativeChatPending(echoRows, previous, pendingKey, landedImagePendingIds)
    )
  }, [echoRows, matches, messages, pending, pendingKey, transcriptSettled])

  return {
    draftKey,
    setComposerText,
    appendComposerText,
    getComposerEditGeneration,
    pending: visiblePending,
    imagePreviewsByMessageId: pendingKey
      ? (imagePreviewsBySession[pendingKey] ?? NO_IMAGE_PREVIEWS)
      : NO_IMAGE_PREVIEWS,
    captureSendOrigin,
    readSeededLaunchDraft,
    readSeededLaunchDraftSeed,
    clearDraftForSend,
    restoreRejectedDraft,
    showSend,
    refuseSend,
    withdrawSend,
    holdUnconfirmedSend
  }
}
