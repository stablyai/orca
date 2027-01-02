import {
  AgentConversationCopyError,
  AgentConversationNotCopiedError
} from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import { access, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentSessionRewindFork } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { retryHeavyWorkers, spawnHeavyWorker } from '../../utility-worker-host/heavy-worker-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles
} from '../../filesystem/durable-file-write'
import type { ClaudeForkCheckpoint } from './claude-conversation-fork-boundary'
import type { ClaudeConversationForkWork } from './claude-conversation-fork-worker-entry'

const STALE_COPY_AGE_MS = 10 * 60_000

type ConversationCopy = {
  sessionId: string
  resumeCursor: string
  filePath: string
  coverage: { unit: 'claude-entry'; ids: string[] }
  sourceKeepsSchedules?: true
}

/** The native materializer is CPU/memory heavy even when reached through rewind. */
export async function materializeClaudeConversationTranscript(input: {
  sourcePath: string
  sourceSessionId: string
  throughEntryId?: string
  checkpoint?: ClaudeForkCheckpoint
  rewind?: true
  destinationDirectory?: string
  title?: string
  rewriteCwd?: string
  signal?: AbortSignal
}): Promise<ConversationCopy | null> {
  input.signal?.throwIfAborted()
  const destinationDirectory = input.destinationDirectory ?? dirname(input.sourcePath)
  const stagingPath = join(destinationDirectory, 'conversation.jsonl')
  // Quitting mid-copy skips the cleanup below.
  await removeStaleDurableWriteTempFiles(stagingPath, { minimumAgeMs: STALE_COPY_AGE_MS })
  const temporaryPath = durableWriteTempPath(stagingPath)
  const signal = input.signal
  const failure = input.rewind
    ? 'Claude could not rewind this chat. Try again.'
    : 'Claude could not copy this chat. Try again.'
  const workerData: ClaudeConversationForkWork = {
    sourcePath: input.sourcePath,
    sourceSessionId: input.sourceSessionId,
    throughEntryId: input.throughEntryId,
    checkpoint: input.checkpoint,
    ...(input.rewind ? { rewind: true as const } : {}),
    title: input.title,
    ...(input.rewriteCwd ? { rewriteCwd: input.rewriteCwd } : {}),
    destinationDirectory,
    temporaryPath
  }
  // Rewind and copy are user actions; asking again is how a user retries after repeated crashes.
  retryHeavyWorkers()
  const worker = await spawnClaudeConversationWorker(workerData)
  let abort: () => void = () => undefined
  // A copy the worker published for a call that then failed or was canceled is removed below.
  let published: string | undefined
  let returned = false
  try {
    const copy = await new Promise<ConversationCopy | null>((resolve, reject) => {
      abort = () =>
        reject(
          new AgentConversationCopyError(
            input.rewind ? failure : 'Claude took too long to copy this chat. Try again.'
          )
        )
      signal?.addEventListener('abort', abort, { once: true })
      worker.on(
        'message',
        (message: {
          publishing?: string
          result?: ConversationCopy | null
          error?: string
          notCopied?: AgentConversationNotCopiedError['reason']
        }) => {
          if (message.publishing !== undefined) {
            const publish = !signal?.aborted
            published = publish ? message.publishing : undefined
            worker.postMessage(publish ? 'publish' : 'stop')
            return
          }
          if (message.error) {
            reject(
              message.notCopied && !input.rewind
                ? new AgentConversationNotCopiedError(message.error, message.notCopied)
                : new AgentConversationCopyError(failure)
            )
          } else {
            resolve(message.result ?? null)
          }
        }
      )
      worker.once('error', (error) =>
        reject(
          new AgentConversationCopyError(
            ('code' in error && error.code === 'ERR_WORKER_OUT_OF_MEMORY') ||
              error.message.includes('memory')
              ? `Claude ran out of memory while ${input.rewind ? 'rewinding' : 'copying'} this chat. Close other apps, then try again.`
              : failure,
            { cause: error }
          )
        )
      )
      worker.once('exit', (code) => {
        if (code !== 0) {
          reject(new AgentConversationCopyError(failure))
        }
      })
      if (signal?.aborted) {
        abort()
      }
    })
    returned = true
    return copy
  } finally {
    signal?.removeEventListener('abort', abort)
    await worker.terminate()
    await rm(temporaryPath, { force: true })
    if (published && !returned) {
      await rm(published, { force: true })
    }
  }
}

export async function materializeClaudeRewindTranscript(
  sourcePath: string,
  fork: AgentSessionRewindFork,
  destinationDirectory?: string
): Promise<AgentSessionRewindFork> {
  if (!fork.throughEntryId) {
    return { ...fork, materialized: true, coverage: [] }
  }
  const copy = await materializeClaudeConversationTranscript({
    sourcePath,
    rewind: true,
    sourceSessionId: fork.sourceSessionId,
    throughEntryId: fork.throughEntryId,
    destinationDirectory
  })
  return copy
    ? {
        ...fork,
        sessionId: copy.sessionId,
        resumeCursor: copy.resumeCursor,
        coverage: copy.coverage.ids,
        materialized: true
      }
    : {
        sessionId: fork.sessionId,
        sourceSessionId: fork.sourceSessionId,
        replacesSessionId: fork.replacesSessionId,
        materialized: true,
        coverage: []
      }
}

async function firstExistingPath(paths: readonly string[]): Promise<string | undefined> {
  for (const path of paths) {
    if (
      await access(path).then(
        () => true,
        () => false
      )
    ) {
      return path
    }
  }
  return undefined
}

export async function spawnClaudeConversationWorker(workerData: unknown) {
  const compiled = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'claude-conversation-fork-worker-entry.js'
  )
  const installed = await firstExistingPath([
    compiled,
    join(dirname(compiled), '..', 'claude-conversation-fork-worker-entry.js')
  ])
  const entry = installed
    ? installed
    : new URL('./claude-conversation-fork-worker-entry.ts', import.meta.url)
  return spawnHeavyWorker(entry, { name: 'orca-claude-rewind-transcript', workerData })
}
