import { useCallback, useMemo, useRef } from 'react'
import * as z from 'zod'
import {
  flushDurableDraftFields,
  isDurableDraftLoaded,
  loadDurableDraftFields,
  readDurableDraftFields,
  useDurableDraftField
} from '../../drafts/durable-draft-fields'
import { draftTextHash, flushPendingDraftRow } from '../../drafts/durable-draft-rows'

const sentCommitSchema = z.union([
  z.object({ id: z.string(), messageHash: z.string() }),
  z.object({ id: z.string(), message: z.string() })
])

export type SentCommit = { readonly id: string; readonly messageHash: string }
type SentCommitDraftKeys = {
  /** Sibling row for the in-flight commit record so a near-cap message row never overflows. */
  sentKey: string
  /** Message draft row, also read for legacy `sent` records saved before the row split. */
  messageKey: string
}

/** `isLatest`: no later commit took its place, and no other screen heard the answer first. */
export type RecoveredCommit = { wasMade: boolean; isLatest: boolean }

type CommitReply = Promise<{ recovered: boolean }>
type Requests = {
  sendCommitRequest: (
    message: string,
    beforeSend: (clientWriteId: string) => Promise<void>
  ) => CommitReply
  recoverCommitRequest: (clientWriteId: string) => Promise<boolean>
}

const hashCommitMessage = (message: string): string => draftTextHash(message.trim())

export function matchesSentCommitMessage(
  sent: Pick<SentCommit, 'messageHash'>,
  currentMessage: string
): boolean {
  return hashCommitMessage(currentMessage) === sent.messageHash
}

function readSentCommit(saved: string): SentCommit | null {
  try {
    if (!saved) {
      return null
    }
    const parsed = sentCommitSchema.parse(JSON.parse(saved))
    return 'messageHash' in parsed
      ? parsed
      : { id: parsed.id, messageHash: hashCommitMessage(parsed.message) }
  } catch {
    return null
  }
}

/** A commit is saved in a sibling row while it runs, so an app closed meanwhile can ask for its answer once reopened. */
export function useSentCommit(draftKeys: SentCommitDraftKeys, requests: Requests) {
  const { sentKey, messageKey } = draftKeys
  const { sendCommitRequest: send, recoverCommitRequest: recover } = requests
  const [saved, setSaved] = useDurableDraftField(sentKey, 'sent')
  const [legacySaved, setLegacySaved] = useDurableDraftField(messageKey, 'sent')
  const sentCommit = useMemo(
    () => readSentCommit(saved) ?? readSentCommit(legacySaved),
    [legacySaved, saved]
  )
  // This screen already waits for that answer, so it must not ask again.
  const awaitedIdRef = useRef<string | null>(null)
  // A later commit may have replaced it, and that one keeps its own id.
  const forgetSentCommit = useCallback(
    (id: string): boolean => {
      const current = readSentCommit(readDurableDraftFields(sentKey).sent ?? '')
      const legacy = readSentCommit(readDurableDraftFields(messageKey).sent ?? '')
      if (legacy !== null && (legacy.id === id || current?.id === id)) {
        setLegacySaved('')
      }
      if (current !== null) {
        const isCurrent = current.id === id
        if (isCurrent) {
          setSaved('')
        }
        return isCurrent
      }
      return legacy?.id === id
    },
    [messageKey, sentKey, setLegacySaved, setSaved]
  )
  const sendCommitRequest = useCallback(
    async (message: string): CommitReply => {
      let sentId: string | null = null
      try {
        return await send(message, async (id) => {
          sentId = id
          awaitedIdRef.current = id
          flushPendingDraftRow(messageKey)
          setLegacySaved('')
          setSaved(
            JSON.stringify({ id, messageHash: hashCommitMessage(message) } satisfies SentCommit)
          )
          // Join any queued message-row save without re-snapshotting an already-clean near-cap row.
          await Promise.all([loadDurableDraftFields(messageKey), flushDurableDraftFields(sentKey)])
        })
      } finally {
        if (sentId !== null) {
          forgetSentCommit(sentId)
        }
      }
    },
    [forgetSentCommit, messageKey, send, sentKey, setLegacySaved, setSaved]
  )
  const recoverCommitRequest = useCallback(
    async (id: string): Promise<RecoveredCommit> => {
      if (awaitedIdRef.current === id) {
        return { wasMade: false, isLatest: false }
      }
      awaitedIdRef.current = id
      let wasMade: boolean
      try {
        wasMade = await recover(id)
      } catch {
        if (awaitedIdRef.current === id) {
          awaitedIdRef.current = null
        }
        return { wasMade: false, isLatest: false }
      }
      // Separate rows load independently; wait for both before forgetting or clearing so an unread legacy record cannot resurface.
      if (!isDurableDraftLoaded(messageKey) || !isDurableDraftLoaded(sentKey)) {
        const [messageReady, sentReady] = await Promise.all([
          isDurableDraftLoaded(messageKey) ||
            loadDurableDraftFields(messageKey, undefined, 'retry'),
          isDurableDraftLoaded(sentKey) || loadDurableDraftFields(sentKey, undefined, 'retry')
        ])
        if (!messageReady || !sentReady) {
          if (awaitedIdRef.current === id) {
            awaitedIdRef.current = null
          }
          return { wasMade, isLatest: false }
        }
      }
      return { wasMade, isLatest: forgetSentCommit(id) }
    },
    [forgetSentCommit, messageKey, recover, sentKey]
  )
  return { sentCommit, sendCommitRequest, recoverCommitRequest }
}
