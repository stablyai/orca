import { once } from 'node:events'
import { mainChain } from './claude-transcript-chain'
import { readClaudeTranscriptTailFromSavedMessage } from './claude-transcript-tail'
import type {
  ClaudeTranscriptRecoveryMessage,
  ClaudeTranscriptRecoveryWork
} from './claude-transcript-recovery'
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { createReadStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { parentPort, workerData } from 'node:worker_threads'

import { publishClaudeConversationTranscript } from './claude-conversation-transcript-publication'
import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import {
  claudeConversationForkBoundary,
  isClaudeConversationEntry,
  type ClaudeForkCheckpoint
} from './claude-conversation-fork-boundary'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'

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

async function fork(input: ClaudeConversationForkWork) {
  const { forkSession } = await import('@anthropic-ai/claude-agent-sdk')
  const entries: SessionStoreEntry[] = []
  const stream = createReadStream(input.sourcePath)
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      try {
        const value = JSON.parse(line)
        if (value && typeof value.type === 'string') {
          entries.push(value)
        }
      } catch {
        // Ignore a crash-torn line, as the native reader does.
      }
    }
  } finally {
    stream.destroy()
  }
  const throughEntryId = input.checkpoint
    ? claudeConversationForkBoundary(entries, input.checkpoint)
    : input.throughEntryId
  let resumeCursor: string | undefined
  let coverage: string[] = []
  const result = await forkSession(input.sourceSessionId, {
    upToMessageId: throughEntryId,
    ...(input.title ? { title: input.title } : {}),
    sessionStore: {
      load: async () => entries,
      append: async (key, entries) => {
        // Forked compaction boundaries get new uuids too; covered, catch-up does not redraw them.
        coverage = entries.flatMap((entry) =>
          isClaudeConversationEntry(entry)
            ? [entry.uuid]
            : entry.type === 'system' &&
                entry.subtype === 'compact_boundary' &&
                typeof entry.uuid === 'string'
              ? [entry.uuid]
              : []
        )

        resumeCursor = entries.findLast(
          (entry) => entry.type === 'assistant' || entry.type === 'user'
        )?.uuid
        if (!resumeCursor) {
          return
        }
        await mkdir(input.destinationDirectory, { recursive: true })
        await publishClaudeConversationTranscript(
          input.temporaryPath,
          join(input.destinationDirectory, `${key.sessionId}.jsonl`),
          entries
        )
      }
    }
  })
  return resumeCursor
    ? {
        sessionId: result.sessionId,
        resumeCursor,
        coverage: { unit: 'claude-entry' as const, ids: coverage },
        filePath: join(input.destinationDirectory, `${result.sessionId}.jsonl`)
      }
    : null
}

async function readRecoveryRows(filePath: string) {
  const rows: Record<string, unknown>[] = []
  const stream = createReadStream(filePath)
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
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
  return mainChain(rows, '').rows
}

async function recoveryRequest(message: ClaudeTranscriptRecoveryMessage) {
  const response = once(parentPort!, 'message')
  parentPort?.postMessage(message)
  const [reply] = await response
  return reply
}

async function recover(input: ClaudeTranscriptRecoveryWork) {
  let rows: Record<string, unknown>[]
  if (input.savedMessage) {
    const { tail, recoveryRows } = await readClaudeTranscriptTailFromSavedMessage({
      ...input.savedMessage,
      filePath: input.filePath,
      check: () => {},
      readSavedMessageId: async (itemIds) => {
        const id = await recoveryRequest({ itemIds })
        return typeof id === 'string' ? id : undefined
      }
    })
    if (tail) {
      parentPort?.postMessage({
        tailRewound: tail.rewound
      } satisfies ClaudeTranscriptRecoveryMessage)
      rows = tail.rows
    } else if (recoveryRows) {
      rows = recoveryRows
    } else {
      parentPort?.postMessage({ tooLarge: true } satisfies ClaudeTranscriptRecoveryMessage)
      return null
    }
  } else {
    rows = await readRecoveryRows(input.filePath)
  }
  for (let index = 0; index < rows.length; index += 128) {
    await recoveryRequest({ rows: rows.slice(index, index + 128) })
  }
  return null
}

;(workerData.kind === 'recover' ? recover(workerData) : fork(workerData)).then(
  (result) => parentPort?.postMessage({ result }),
  (error) =>
    parentPort?.postMessage({
      error: error instanceof Error ? error.message : String(error),
      copyError: error instanceof AgentConversationCopyError
    })
)
