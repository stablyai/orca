import { spawnClaudeConversationWorker } from './claude-rewind-transcript'
import type { ClaudeTranscriptTail } from './claude-transcript-chain'

type SavedClaudeMessage = { providerSessionId: string; includeLeaf: boolean }

export type ClaudeTranscriptRecoveryWork = {
  kind: 'recover'
  filePath: string
  savedMessage?: SavedClaudeMessage
}

export type ClaudeTranscriptRecoveryMessage =
  | { itemIds: readonly string[] }
  | { tailRewound: boolean }
  | { tooLarge: true }
  | { rows: Record<string, unknown>[] }
  | { result: null }
  | { error: string }

type RecoveryResult = ClaudeTranscriptTail | 'transcript-too-large' | null

/** The active-chain scan stays off the main process; acknowledge each chunk after staging it. */
export async function recoverClaudeTranscript(input: {
  filePath: string
  signal: AbortSignal
  savedMessage?: SavedClaudeMessage & {
    readSavedMessageId: (itemIds: readonly string[]) => Promise<string | undefined>
  }
  consumeRows: (rows: readonly Record<string, unknown>[]) => Promise<void>
}): Promise<RecoveryResult> {
  input.signal.throwIfAborted()
  const { savedMessage } = input
  const work: ClaudeTranscriptRecoveryWork = {
    kind: 'recover',
    filePath: input.filePath,
    ...(savedMessage && {
      savedMessage: {
        providerSessionId: savedMessage.providerSessionId,
        includeLeaf: savedMessage.includeLeaf
      }
    })
  }
  const worker = spawnClaudeConversationWorker(work)
  let tail: ClaudeTranscriptTail | null = null
  let abort = () => {}
  try {
    return await new Promise<RecoveryResult>((resolve, reject) => {
      abort = () => reject(input.signal.reason)
      input.signal.addEventListener('abort', abort, { once: true })
      worker.on('message', (message: ClaudeTranscriptRecoveryMessage, release?: () => void) => {
        void (async () => {
          input.signal.throwIfAborted()
          if ('itemIds' in message) {
            const id = await savedMessage?.readSavedMessageId(message.itemIds)
            input.signal.throwIfAborted()
            worker.postMessage(id)
          } else if ('tailRewound' in message) {
            tail = { rewound: message.tailRewound, rows: [] }
          } else if ('rows' in message) {
            if (tail) {
              tail.rows.push(...message.rows)
            } else {
              await input.consumeRows(message.rows)
            }
            input.signal.throwIfAborted()
            worker.postMessage('next')
          } else if ('error' in message) {
            reject(new Error(message.error))
          } else {
            resolve('tooLarge' in message ? 'transcript-too-large' : tail)
          }
        })()
          .finally(release)
          .catch(reject)
      })
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error('Claude history scan failed')))
      if (input.signal.aborted) {
        abort()
      }
    })
  } finally {
    input.signal.removeEventListener('abort', abort)
    await worker.terminate()
  }
}
