import { useCallback, useMemo, useRef } from 'react'
import * as z from 'zod'
import {
  flushDurableDraftFields,
  readDurableDraftFields,
  useDurableDraftField
} from '../../drafts/durable-draft-fields'

const sentCommitSchema = z.object({ id: z.string(), message: z.string() })
export type SentCommit = z.infer<typeof sentCommitSchema>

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

function readSentCommit(saved: string): SentCommit | null {
  try {
    return saved ? sentCommitSchema.parse(JSON.parse(saved)) : null
  } catch {
    return null
  }
}

/** A commit is saved beside its message while it runs, so an app closed meanwhile can ask for its answer once reopened. */
export function useSentCommit(draftKey: string, requests: Requests) {
  const { sendCommitRequest: send, recoverCommitRequest: recover } = requests
  const [saved, setSaved] = useDurableDraftField(draftKey, 'sent')
  const sentCommit = useMemo(() => readSentCommit(saved), [saved])
  // This screen already waits for that answer, so it must not ask again.
  const awaitedIdRef = useRef<string | null>(null)
  // A later commit may have replaced it, and that one keeps its own id.
  const forgetSentCommit = useCallback(
    (id: string): boolean => {
      const isCurrent = readSentCommit(readDurableDraftFields(draftKey).sent ?? '')?.id === id
      if (isCurrent) {
        setSaved('')
      }
      return isCurrent
    },
    [draftKey, setSaved]
  )
  const sendCommitRequest = useCallback(
    async (message: string): CommitReply => {
      let sentId: string | null = null
      try {
        return await send(message, async (id) => {
          sentId = id
          awaitedIdRef.current = id
          setSaved(JSON.stringify({ id, message } satisfies SentCommit))
          await flushDurableDraftFields(draftKey)
        })
      } finally {
        if (sentId !== null) {
          forgetSentCommit(sentId)
        }
      }
    },
    [draftKey, forgetSentCommit, send, setSaved]
  )
  const recoverCommitRequest = useCallback(
    async (id: string): Promise<RecoveredCommit> => {
      if (awaitedIdRef.current === id) {
        return { wasMade: false, isLatest: false }
      }
      awaitedIdRef.current = id
      const wasMade = await recover(id)
      return { wasMade, isLatest: forgetSentCommit(id) }
    },
    [forgetSentCommit, recover]
  )
  return { sentCommit, sendCommitRequest, recoverCommitRequest }
}
