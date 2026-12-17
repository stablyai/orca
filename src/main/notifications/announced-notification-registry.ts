// Track pending and delivered announcements: journal updates can change renderer-reconstructed IDs.
// Memory-only; after restart, the current status row supplies the fallback ID.
import {
  structuredPromptWasSettled,
  type StructuredAttentionOrigin,
  type StructuredAttentionState
} from '../../shared/agent-session/view/agent-session-attention'
import { agentSessionScopeKey } from '../../shared/agent-session/lifecycle/agent-session-record'
import type {
  NotificationAttentionAcknowledgement,
  NotificationDispatchRequest,
  StructuredNotificationRead
} from '../../shared/notifications/notification-settings-types'
import {
  NotificationAttentionReadFrontiers,
  notificationWasAcknowledged
} from '../../shared/notifications/notification-attention-acknowledgement'
import { createDesktopBannerClaims } from './desktop-banner-claims'
const DEFAULT_MAX_SUBJECTS = 256
const DEFAULT_MAX_IDS_PER_SUBJECT = 20

export type AnnouncedNotification = {
  id: string
  origin?: StructuredAttentionOrigin
  paneKey?: string
  pendingOnly?: true
  /** Outlives views of its chat: only an explicit read or its prompt's answer retires it. */
  viewedPrompt?: true
  /** A displayed chat's completion awaiting its banner: views cannot cancel it, only an explicit read. */
  displayedCompletion?: true
} & Pick<NotificationDispatchRequest, 'worktreeId' | 'executionHost' | 'workspaceExecutionHostId'>

type AnnouncedDetails = Pick<
  NotificationDispatchRequest,
  | 'worktreeId'
  | 'executionHost'
  | 'workspaceExecutionHostId'
  | 'viewedPrompt'
  | 'displayedCompletion'
>

export type AnnouncedNotificationRegistry = {
  /** `mobile`: a phone alert, which must not replace this desktop's pending banner. */
  record: (
    paneKey: string,
    notificationId: string,
    origin?: StructuredAttentionOrigin,
    details?: AnnouncedDetails,
    channel?: 'mobile' | 'desktop'
  ) => readonly AnnouncedNotification[]
  reserveNative: (
    paneKey: string,
    notificationId: string,
    origin?: StructuredAttentionOrigin,
    details?: AnnouncedDetails
  ) => {
    evicted: readonly AnnouncedNotification[]
    isCurrent: () => boolean
    release: () => void
  }
  takeAcknowledged: (
    acknowledgement: NotificationAttentionAcknowledgement,
    executionHost?: NotificationDispatchRequest['executionHost']
  ) => readonly AnnouncedNotification[]
  hasAnnouncement: (request: Pick<NotificationDispatchRequest, 'notificationId'>) => boolean
  /** This desktop already took a banner for this id, and one side was a displayed completion. */
  isDesktopDuplicate: (request: NotificationDispatchRequest) => boolean
  /** Call before submitting a banner; the result frees that attempt's claim if the OS fails it. */
  desktopBannerAttempt: (notificationId: string) => () => void
  /** A displayed completion counts only explicit reads: views of its chat cannot silence it. */
  wasRead: (request: NotificationDispatchRequest) => boolean
  hasUnpositionedSubject: (paneKey: string) => boolean
  /** Journal-positioned announcements require a covering read to retire. */
  isBounded: (notificationId: string) => boolean
  /** Take unpositioned announcements and those covered by this read. */
  take: (paneKey: string, read?: StructuredNotificationRead) => readonly AnnouncedNotification[]
  /** Take a closed chat's viewed-prompt announcements. */
  takeViewedPrompts: (paneKey: string) => readonly AnnouncedNotification[]
  /**
   * Remember the session's last positioned settlement for promptWasSettled,
   * and take the viewed-prompt announcements it answered.
   */
  takeSettledPrompts: (state: StructuredAttentionState) => readonly AnnouncedNotification[]
  /** The session's last settlement already answered this prompt, so it has no banner to keep. */
  promptWasSettled: (request: NotificationDispatchRequest) => boolean
}

export function createAnnouncedNotificationRegistry(limits?: {
  maxSubjects?: number
  maxIdsPerSubject?: number
}): AnnouncedNotificationRegistry {
  const maxSubjects = limits?.maxSubjects ?? DEFAULT_MAX_SUBJECTS
  const maxIdsPerSubject = limits?.maxIdsPerSubject ?? DEFAULT_MAX_IDS_PER_SUBJECT
  const idsBySubject = new Map<string, AnnouncedNotification[]>()
  // A settlement can reach main before the dispatch of the prompt it answered.
  const settledBySession = new Map<string, StructuredAttentionState>()
  const sessionKey = (
    scope: StructuredAttentionState['scope'],
    sessionId: string,
    executionHost: StructuredAttentionState['executionHost']
  ) => [executionHost ?? '', agentSessionScopeKey(scope), sessionId].join('\u0000')

  // Subjects holding viewed-prompt entries per session, so a settlement visits only its own.
  const viewedPromptSubjects = new Map<string, Set<string>>()
  const reindexViewedPrompts = (
    paneKey: string,
    previous: readonly AnnouncedNotification[] | undefined,
    next: readonly AnnouncedNotification[] | undefined
  ) => {
    for (const { viewedPrompt, origin } of previous ?? []) {
      if (origin && viewedPrompt) {
        const subjects = viewedPromptSubjects.get(origin.sessionId)
        if (subjects?.delete(paneKey) && subjects.size === 0) {
          viewedPromptSubjects.delete(origin.sessionId)
        }
      }
    }
    for (const { viewedPrompt, origin } of next ?? []) {
      if (origin && viewedPrompt) {
        const subjects = viewedPromptSubjects.get(origin.sessionId) ?? new Set<string>()
        subjects.add(paneKey)
        viewedPromptSubjects.set(origin.sessionId, subjects)
      }
    }
  }

  const frontiers = new NotificationAttentionReadFrontiers()
  const explicitFrontiers = new NotificationAttentionReadFrontiers()
  const desktopClaims = createDesktopBannerClaims(maxSubjects)
  const takeSelected = (paneKey: string, selects: (entry: AnnouncedNotification) => boolean) => {
    const ids = idsBySubject.get(paneKey)
    if (!ids?.some(selects)) {
      return []
    }
    const selected = ids.filter(selects)
    const kept = ids.filter((entry) => !selects(entry))
    if (kept.length > 0) {
      idsBySubject.set(paneKey, kept)
    } else {
      idsBySubject.delete(paneKey)
    }
    reindexViewedPrompts(paneKey, ids, kept)
    return selected
  }
  const record = (
    paneKey: string,
    notificationId: string,
    origin?: StructuredAttentionOrigin,
    details?: AnnouncedDetails,
    pendingOnly?: true
  ) => {
    const previous = idsBySubject.get(paneKey)
    const ids = (previous ?? []).filter((entry) => entry.id !== notificationId)
    const {
      worktreeId,
      executionHost,
      workspaceExecutionHostId,
      viewedPrompt,
      displayedCompletion
    } = details ?? {}
    const entry: AnnouncedNotification = {
      id: notificationId,
      paneKey,
      origin,
      worktreeId,
      executionHost,
      workspaceExecutionHostId,
      ...(pendingOnly ? { pendingOnly } : {}),
      ...(viewedPrompt ? { viewedPrompt } : {}),
      ...(displayedCompletion ? { displayedCompletion } : {})
    }
    ids.push(entry)
    const evicted = ids.slice(0, Math.max(0, ids.length - maxIdsPerSubject))
    // Reinsertion evicts the least recently announced subject.
    const kept = ids.slice(-maxIdsPerSubject)
    idsBySubject.delete(paneKey)
    idsBySubject.set(paneKey, kept)
    reindexViewedPrompts(paneKey, previous, kept)
    if (idsBySubject.size > maxSubjects) {
      const oldest = idsBySubject.keys().next().value
      if (oldest !== undefined) {
        const oldestIds = idsBySubject.get(oldest)
        evicted.push(...(oldestIds ?? []))
        idsBySubject.delete(oldest)
        reindexViewedPrompts(oldest, oldestIds, undefined)
      }
    }
    return { entry, evicted }
  }

  return {
    hasUnpositionedSubject: (paneKey) =>
      idsBySubject.get(paneKey)?.some((entry) => !entry.origin && !entry.pendingOnly) ?? false,
    hasAnnouncement: (request) =>
      !request.notificationId ||
      [...idsBySubject.values()].some((entries) =>
        entries.some((entry) => entry.id === request.notificationId)
      ),
    isDesktopDuplicate: ({ notificationId, displayedCompletion }) =>
      desktopClaims.isDuplicate(notificationId, displayedCompletion === true),
    desktopBannerAttempt: desktopClaims.attempt,
    wasRead: (request) =>
      (request.displayedCompletion ? explicitFrontiers : frontiers).covers({
        ...request,
        origin: request.structuredOrigin
      }),
    takeAcknowledged: (acknowledgement, executionHost) => {
      frontiers.accept(acknowledgement, executionHost)
      // Read echoes may be a view; only a workspace or chat mark-read is explicit.
      const explicit: NotificationAttentionAcknowledgement =
        acknowledgement.worktree !== undefined
          ? acknowledgement
          : { reads: acknowledgement.reads.filter((read) => read.intent === 'explicit') }
      explicitFrontiers.accept(explicit, executionHost)
      return [...idsBySubject.keys()].flatMap((paneKey) =>
        takeSelected(paneKey, (entry) =>
          notificationWasAcknowledged(
            entry,
            entry.viewedPrompt || entry.displayedCompletion ? explicit : acknowledgement,
            executionHost
          )
        )
      )
    },
    record: (paneKey, notificationId, origin, details, channel) => {
      const existing = idsBySubject.get(paneKey)?.find((entry) => entry.id === notificationId)
      if (channel === 'mobile' && existing) {
        // Keep the entry a pending banner's reservation holds; it is now shown on phones.
        delete existing.pendingOnly
        return []
      }
      if (channel === 'desktop') {
        desktopClaims.markShown(notificationId)
      }
      // Once shown, its banner retires like any other on the next view.
      return record(paneKey, notificationId, origin, { ...details, displayedCompletion: undefined })
        .evicted
    },
    reserveNative: (paneKey, notificationId, origin, details) => {
      const existing = idsBySubject.get(paneKey)?.find((entry) => entry.id === notificationId)
      const pendingOnly = existing && !existing.pendingOnly ? undefined : true
      const { entry, evicted } = record(paneKey, notificationId, origin, details, pendingOnly)
      desktopClaims.claim(notificationId, details?.displayedCompletion === true, entry)
      return {
        evicted,
        isCurrent: () => idsBySubject.get(paneKey)?.includes(entry) ?? false,
        release: () => {
          desktopClaims.release(notificationId, entry)
          delete entry.displayedCompletion
          takeSelected(paneKey, (candidate) => candidate === entry && !!candidate.pendingOnly)
        }
      }
    },
    isBounded: (notificationId) =>
      [...idsBySubject.values()].some((entries) =>
        entries.some((entry) => entry.id === notificationId && entry.origin !== undefined)
      ),
    take: (paneKey, read) => {
      if (read) {
        frontiers.accept({ reads: [read] }, read.executionHost)
        if (read.intent === 'explicit') {
          explicitFrontiers.accept({ reads: [read] }, read.executionHost)
        }
      }
      return takeSelected(
        paneKey,
        (entry) =>
          !entry.origin ||
          Boolean(
            read &&
            ((!entry.viewedPrompt && !entry.displayedCompletion) || read.intent === 'explicit') &&
            notificationWasAcknowledged(entry, { reads: [read] }, read.executionHost)
          )
      )
    },
    takeViewedPrompts: (paneKey) => takeSelected(paneKey, (entry) => entry.viewedPrompt === true),
    takeSettledPrompts: (state) => {
      // Only a positioned state can judge a prompt dispatched after it.
      if (state.journalCursor) {
        const key = sessionKey(state.scope, state.sessionId, state.executionHost)
        settledBySession.delete(key)
        settledBySession.set(key, state)
        const oldest = settledBySession.keys().next().value
        if (settledBySession.size > maxSubjects && oldest !== undefined) {
          settledBySession.delete(oldest)
        }
      }
      const subjects = viewedPromptSubjects.get(state.sessionId)
      if (!subjects) {
        return []
      }
      return [...subjects].flatMap((paneKey) =>
        takeSelected(
          paneKey,
          ({ viewedPrompt, origin, executionHost }) =>
            viewedPrompt === true && structuredPromptWasSettled(origin, executionHost, state)
        )
      )
    },
    promptWasSettled: ({ structuredOrigin: origin, executionHost }) => {
      if (!origin) {
        return false
      }
      const state = settledBySession.get(sessionKey(origin.scope, origin.sessionId, executionHost))
      // A state from another epoch may predate the prompt.
      return (
        state !== undefined &&
        state.journalCursor?.epoch === origin.journalCursor.epoch &&
        structuredPromptWasSettled(origin, executionHost, state)
      )
    }
  }
}
