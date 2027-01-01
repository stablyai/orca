import { useCallback, useMemo } from 'react'
import * as z from 'zod'
import { flushDurableDraftFields, useDurableDraftField } from '../../drafts/durable-draft-fields'
import { UnconfirmedCommitError } from './unconfirmed-commit'

const sentCommitSchema = z.object({ id: z.string(), message: z.string() })
export type SentCommit = z.infer<typeof sentCommitSchema>

type CommitReply = Promise<{ recovered: boolean }>
type Requests = {
  sendCommitRequest: (
    message: string,
    beforeSend: (clientWriteId: string) => Promise<void>
  ) => CommitReply
  recoverCommitRequest: (clientWriteId: string) => CommitReply
}

function readSentCommit(saved: string): SentCommit | null {
  try {
    return saved ? sentCommitSchema.parse(JSON.parse(saved)) : null
  } catch {
    return null
  }
}

/** A commit is saved beside its message until its answer comes, so the app can still ask for it once reopened. */
export function useSentCommit(draftKey: string, requests: Requests) {
  const { sendCommitRequest: send, recoverCommitRequest: recover } = requests
  const [saved, setSaved] = useDurableDraftField(draftKey, 'sent')
  const sentCommit = useMemo(() => readSentCommit(saved), [saved])
  const sendCommitRequest = useCallback(
    async (message: string): CommitReply => {
      try {
        const reply = await send(message, async (id) => {
          setSaved(JSON.stringify({ id, message } satisfies SentCommit))
          await flushDurableDraftFields(draftKey)
        })
        setSaved('')
        return reply
      } catch (error) {
        // Without an answer it stays, to be asked for once the computer is back.
        if (!(error instanceof UnconfirmedCommitError)) {
          setSaved('')
        }
        throw error
      }
    },
    [draftKey, send, setSaved]
  )
  const recoverCommitRequest = useCallback(
    async (id: string): CommitReply => {
      try {
        return await recover(id)
      } finally {
        setSaved('')
      }
    },
    [recover, setSaved]
  )
  return { sentCommit, sendCommitRequest, recoverCommitRequest }
}
