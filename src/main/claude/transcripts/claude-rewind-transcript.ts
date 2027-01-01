import {
  AgentConversationCopyCancelledError,
  AgentConversationCopyError,
  AgentConversationNotCopiedError
} from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AgentSessionRewindFork } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { isHostShuttingDown, onHostShutdown } from '../../host/host-shutdown-state'
import { retryHeavyWorkers, spawnHeavyWorker } from '../../utility-worker-host/heavy-worker-spawn'
import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles
} from '../../filesystem/durable-file-write'
import { removeTranscriptTempFile } from './claude-conversation-transcript-publication'
import type { ClaudeForkCheckpoint } from './claude-conversation-fork-boundary'
import type { ClaudeConversationForkWork } from './claude-conversation-fork-worker-entry'

const STALE_TEMP_CLEANUP_MIN_AGE_MS = 5 * 60_000
const WORKER_GRACEFUL_ABORT_WAIT_MS = 150

type ConversationCopy = {
  sessionId: string
  resumeCursor: string
  filePath: string
  coverage: { unit: 'claude-entry'; ids: string[] }
  sourceKeepsSchedules?: true
}

type ActiveClaudeTranscriptCopy = {
  abort: () => void
  settled: Promise<void>
}

const activeClaudeTranscriptCopies = new Set<ActiveClaudeTranscriptCopy>()

function isTimeoutAbortReason(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'TimeoutError'
}

function abortErrorForCopy(
  signal: AbortSignal,
  rewind: boolean | undefined,
  failure: string
): Error {
  if (isTimeoutAbortReason(signal.reason)) {
    return new AgentConversationCopyError(
      rewind ? failure : 'Claude took too long to copy this chat. Try again.'
    )
  }
  return new AgentConversationCopyCancelledError()
}

function abortActiveClaudeTranscriptCopies(): void {
  for (const active of activeClaudeTranscriptCopies) {
    active.abort()
  }
}

onHostShutdown(abortActiveClaudeTranscriptCopies)

/** Abort and await cleanup of all active Claude transcript copy workers before host exit. */
export async function abortAndDrainClaudeTranscriptCopies(): Promise<void> {
  abortActiveClaudeTranscriptCopies()
  await Promise.allSettled([...activeClaudeTranscriptCopies].map((entry) => entry.settled))
}

function awaitClaudeForkWorker(
  worker: HostedWorkerThread,
  signal: AbortSignal,
  rewind: boolean | undefined,
  failure: string
): Promise<ConversationCopy | null> {
  return new Promise<ConversationCopy | null>((resolve, reject) => {
    const abort = () => {
      try {
        worker.postMessage({ type: 'abort' })
      } catch {
        // Worker may already be exiting; terminate and temp cleanup still run in finally.
      }
      reject(abortErrorForCopy(signal, rewind, failure))
    }
    const detach = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    worker.once(
      'message',
      (message: {
        result?: ConversationCopy | null
        aborted?: true
        error?: string
        notCopied?: AgentConversationNotCopiedError['reason']
      }) => {
        detach()
        if (message.aborted) {
          reject(abortErrorForCopy(signal, rewind, failure))
        } else if (message.error) {
          reject(
            message.notCopied && !rewind
              ? new AgentConversationNotCopiedError(message.error, message.notCopied)
              : new AgentConversationCopyError(failure)
          )
        } else {
          resolve(message.result ?? null)
        }
      }
    )
    worker.once('error', (error) => {
      detach()
      reject(
        new AgentConversationCopyError(
          ('code' in error && error.code === 'ERR_WORKER_OUT_OF_MEMORY') ||
            error.message.includes('memory')
            ? `Claude ran out of memory while ${rewind ? 'rewinding' : 'copying'} this chat. Close other apps, then try again.`
            : failure,
          { cause: error }
        )
      )
    })
    worker.once('exit', (code) => {
      detach()
      if (code !== 0) {
        reject(
          signal.aborted
            ? abortErrorForCopy(signal, rewind, failure)
            : new AgentConversationCopyError(failure)
        )
      }
    })
    if (signal.aborted) {
      abort()
    }
  })
}

async function waitGracefulAbortExit(exited: Promise<void>): Promise<void> {
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    exited,
    new Promise<void>((resolve) => {
      graceTimer = setTimeout(resolve, WORKER_GRACEFUL_ABORT_WAIT_MS)
    })
  ])
  clearTimeout(graceTimer)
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
  signal?: AbortSignal
}): Promise<ConversationCopy | null> {
  const failure = input.rewind
    ? 'Claude could not rewind this chat. Try again.'
    : 'Claude could not copy this chat. Try again.'
  if (isHostShuttingDown()) {
    throw new AgentConversationCopyCancelledError()
  }
  if (input.signal?.aborted) {
    throw abortErrorForCopy(input.signal, input.rewind, failure)
  }
  const destinationDirectory = input.destinationDirectory ?? dirname(input.sourcePath)
  const conversationTempBase = join(destinationDirectory, 'conversation.jsonl')
  const temporaryPath = durableWriteTempPath(conversationTempBase)
  void removeStaleDurableWriteTempFiles(conversationTempBase, {
    minimumAgeMs: STALE_TEMP_CLEANUP_MIN_AGE_MS
  }).catch(() => undefined)
  const shutdownController = new AbortController()
  const signal = input.signal
    ? AbortSignal.any([input.signal, shutdownController.signal])
    : shutdownController.signal
  const workerData: ClaudeConversationForkWork = {
    sourcePath: input.sourcePath,
    sourceSessionId: input.sourceSessionId,
    throughEntryId: input.throughEntryId,
    checkpoint: input.checkpoint,
    title: input.title,
    destinationDirectory,
    temporaryPath
  }
  // Rewind and copy are user actions; asking again is how a user retries after repeated crashes.
  retryHeavyWorkers()
  const worker = spawnClaudeConversationWorker(workerData)
  const exited = Promise.withResolvers<void>()
  worker.once('exit', () => exited.resolve())
  const settled = Promise.withResolvers<void>()
  const tracked: ActiveClaudeTranscriptCopy = {
    abort: () => shutdownController.abort(new AgentConversationCopyCancelledError()),
    settled: settled.promise
  }
  activeClaudeTranscriptCopies.add(tracked)
  try {
    return await awaitClaudeForkWorker(worker, signal, input.rewind, failure)
  } finally {
    if (signal.aborted) {
      await waitGracefulAbortExit(exited.promise)
    }
    await worker.terminate().catch(() => undefined)
    await removeTranscriptTempFile(temporaryPath)
    activeClaudeTranscriptCopies.delete(tracked)
    settled.resolve()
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

export function spawnClaudeConversationWorker(workerData: unknown) {
  const compiled = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'claude-conversation-fork-worker-entry.js'
  )
  const installed = [
    compiled,
    join(dirname(compiled), '..', 'claude-conversation-fork-worker-entry.js')
  ].find(existsSync)
  const entry = installed
    ? installed
    : new URL('./claude-conversation-fork-worker-entry.ts', import.meta.url)
  return spawnHeavyWorker(entry, { name: 'orca-claude-rewind-transcript', workerData })
}
