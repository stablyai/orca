import { useCallback, useMemo } from 'react'
import * as z from 'zod'
import { flushDurableDraftFields, useDurableDraftField } from '../../drafts/durable-draft-fields'

const sentCommitSchema = z.object({ id: z.string(), message: z.string() })
export type SentCommit = z.infer<typeof sentCommitSchema>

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
  const sendCommitRequest = useCallback(
    async (message: string): CommitReply => {
      try {
        return await send(message, async (id) => {
          setSaved(JSON.stringify({ id, message } satisfies SentCommit))
          await flushDurableDraftFields(draftKey)
        })
      } finally {
        setSaved('')
      }
    },
    [draftKey, send, setSaved]
  )
  const recoverCommitRequest = useCallback(
    async (id: string): Promise<boolean> => {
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
