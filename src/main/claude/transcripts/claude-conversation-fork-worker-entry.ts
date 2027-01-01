import { once } from 'node:events'
import { readTranscriptLines } from '../../native-chat/transcript-streaming/transcript-stream-lines'
import { mainChain } from './claude-transcript-tail'
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { createReadStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'

import { publishClaudeConversationTranscript } from './claude-conversation-transcript-publication'
import { AgentConversationNotCopiedError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import {
  claudeConversationForkBoundary,
  isClaudeConversationEntry,
  type ClaudeForkCheckpoint
} from './claude-conversation-fork-boundary'
import { leaveSchedulesWithSource } from './claude-copied-schedules'
import {
  installWorkerSendLedger,
  signalHostedUtilityWorkerLoaded
} from '../../worker-threads/worker-send-ledger'
import { errorMessage } from '#shared/errors/error-message'

installWorkerSendLedger('orca-claude-rewind-transcript')

export type ClaudeConversationForkWork = {
  sourcePath: string
  sourceSessionId: string
  throughEntryId?: string
  checkpoint?: ClaudeForkCheckpoint
  destinationDirectory: string
  temporaryPath: string
  title?: string
}

function workerAbortError(): Error {
  const error = new Error('Claude conversation copy cancelled.')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw workerAbortError()
  }
}

async function readSourceEntries(sourcePath: string, signal: AbortSignal) {
  throwIfAborted(signal)
  const entries: SessionStoreEntry[] = []
  const stream = createReadStream(sourcePath)
  const onAbort = () => stream.destroy()
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    for await (const line of readTranscriptLines(stream)) {
      throwIfAborted(signal)
      try {
        const value = JSON.parse(line)
        if (value && typeof value.type === 'string') {
          entries.push(value)
        }
      } catch {
        // Ignore a crash-torn line, as the native reader does.
      }
    }
    throwIfAborted(signal)
    return entries
  } finally {
    signal.removeEventListener('abort', onAbort)
    stream.destroy()
  }
}

async function fork(input: ClaudeConversationForkWork, signal: AbortSignal) {
  throwIfAborted(signal)
  const { forkSession } = await import('@anthropic-ai/claude-agent-sdk')
  const entries = await readSourceEntries(input.sourcePath, signal)
  throwIfAborted(signal)
  const throughEntryId = input.checkpoint
    ? claudeConversationForkBoundary(entries, input.checkpoint)
    : input.throughEntryId
  let resumeCursor: string | undefined
  let coverage: string[] = []
  let sourceKeepsSchedules = false
  const result = await forkSession(input.sourceSessionId, {
    upToMessageId: throughEntryId,
    ...(input.title ? { title: input.title } : {}),
    sessionStore: {
      load: async () => {
        throwIfAborted(signal)
        return entries
      },
      append: async (key, copied) => {
        throwIfAborted(signal)
        // A rewind has no checkpoint: it stays the same chat, so it keeps its schedules.
        const schedules = input.checkpoint ? leaveSchedulesWithSource(entries, copied) : null
        const kept = schedules?.entries ?? copied
        sourceKeepsSchedules = schedules?.sourceKeepsSchedules ?? false
        // Forked compaction boundaries get new uuids too; covered, catch-up does not redraw them.
        coverage = kept.flatMap((entry) =>
          isClaudeConversationEntry(entry)
            ? [entry.uuid]
            : entry.type === 'system' &&
                entry.subtype === 'compact_boundary' &&
                typeof entry.uuid === 'string'
              ? [entry.uuid]
              : []
        )

        resumeCursor = kept.findLast(
          (entry) => entry.type === 'assistant' || entry.type === 'user'
        )?.uuid
        if (!resumeCursor) {
          return
        }
        throwIfAborted(signal)
        await mkdir(input.destinationDirectory, { recursive: true })
        await publishClaudeConversationTranscript(
          input.temporaryPath,
          join(input.destinationDirectory, `${key.sessionId}.jsonl`),
          kept,
          signal
        )
      }
    }
  })
  throwIfAborted(signal)
  return resumeCursor
    ? {
        sessionId: result.sessionId,
        resumeCursor,
        coverage: { unit: 'claude-entry' as const, ids: coverage },
        filePath: join(input.destinationDirectory, `${result.sessionId}.jsonl`),
        ...(sourceKeepsSchedules ? { sourceKeepsSchedules: true as const } : {})
      }
    : null
}

async function recover(filePath: string) {
  const rows: Record<string, unknown>[] = []
  const stream = createReadStream(filePath)
  try {
    for await (const line of readTranscriptLines(stream)) {
      try {
        const value = JSON.parse(line)
        if (
          value &&
          typeof value.uuid === 'string' &&
          value.isSidechain !== true &&
          value.parent_tool_use_id == null
        ) {
          rows.push(value)
        }
      } catch {
        /* A torn line is left for the next read. */
      }
    }
  } finally {
    stream.destroy()
  }
  const chain = mainChain(rows, '').rows
  for (let index = 0; index < chain.length; index += 128) {
    const ack = once(parentPort!, 'message')
    parentPort?.postMessage({ rows: chain.slice(index, index + 128) })
    await ack
  }
  return null
}

const forkAbortController = new AbortController()
if (workerData.kind !== 'recover') {
  parentPort?.on('message', (message: unknown) => {
    if (
      typeof message === 'object' &&
      message !== null &&
      'type' in message &&
      message.type === 'abort'
    ) {
      forkAbortController.abort()
    }
  })
}

signalHostedUtilityWorkerLoaded()
;(workerData.kind === 'recover'
  ? recover(workerData.filePath)
  : fork(workerData, forkAbortController.signal)
).then(
  (result) => parentPort?.postMessage({ result }),
  (error) => {
    if (
      forkAbortController.signal.aborted ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      parentPort?.postMessage({ aborted: true })
      return
    }
    parentPort?.postMessage({
      error: errorMessage(error),
      ...(error instanceof AgentConversationNotCopiedError ? { notCopied: error.reason } : {})
    })
  }
)
