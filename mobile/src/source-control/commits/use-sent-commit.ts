import { useCallback, useMemo, type RefObject } from 'react'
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

/**
 * A commit is saved beside its message until its answer comes, so the app can still ask for it once reopened.
 * So is a refusal that comes while no screen can show it.
 */
export function useSentCommit(
  draftKey: string,
  requests: Requests,
  mountedRef: RefObject<boolean>
) {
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
        // Without an answer it is asked for once the computer is back.
        if (mountedRef.current && !(error instanceof UnconfirmedCommitError)) {
          setSaved('')
        }
        throw error
      }
    },
    [draftKey, mountedRef, send, setSaved]
  )
  const recoverCommitRequest = useCallback(
    async (id: string): CommitReply => {
      try {
        const reply = await recover(id)
        setSaved('')
        return reply
      } catch (error) {
        if (mountedRef.current) {
          setSaved('')
        }
        throw error
      }
    },
    [mountedRef, recover, setSaved]
  )
  return { sentCommit, sendCommitRequest, recoverCommitRequest }
}
