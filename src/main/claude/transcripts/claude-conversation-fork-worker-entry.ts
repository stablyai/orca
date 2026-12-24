import { once } from 'node:events'
import { mainChain } from './claude-transcript-tail'
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { createReadStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { createInterface } from 'node:readline'
import { parentPort, workerData } from 'node:worker_threads'

import { publishClaudeConversationTranscript } from './claude-conversation-transcript-publication'
import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import {
  claudeConversationForkBoundary,
  isClaudeConversationEntry,
  type ClaudeForkCheckpoint
} from './claude-conversation-fork-boundary'
import {
  installWorkerSendLedger,
  signalHostedUtilityWorkerLoaded
} from '../../worker-threads/worker-send-ledger'
import { errorMessage } from '../../../shared/errors/error-message'

installWorkerSendLedger('orca-claude-rewind-transcript')

export type ClaudeConversationForkWork = {
  sourcePath: string
  sourceSessionId: string
  throughEntryId?: string
  checkpoint?: ClaudeForkCheckpoint
  destinationDirectory: string
  /** A folder the destination is created below but never recreates, such as a pinned account's
   *  home that a concurrent removal may delete. */
  existingRoot?: string
  temporaryPath: string
  title?: string
}

/** One level at a time without `recursive`, so a removed root fails instead of reappearing. */
async function mkdirBelow(root: string, directory: string): Promise<void> {
  let current = root
  for (const segment of relative(root, directory).split(/[\\/]/).filter(Boolean)) {
    current = join(current, segment)
    await mkdir(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') {
        throw error
      }
    })
  }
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
        await (input.existingRoot
          ? mkdirBelow(input.existingRoot, input.destinationDirectory)
          : mkdir(input.destinationDirectory, { recursive: true }))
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

async function recover(filePath: string) {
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
  const chain = mainChain(rows, '').rows
  for (let index = 0; index < chain.length; index += 128) {
    const ack = once(parentPort!, 'message')
    parentPort?.postMessage({ rows: chain.slice(index, index + 128) })
    await ack
  }
  return null
}

signalHostedUtilityWorkerLoaded()
;(workerData.kind === 'recover' ? recover(workerData.filePath) : fork(workerData)).then(
  (result) => parentPort?.postMessage({ result }),
  (error) =>
    parentPort?.postMessage({
      error: errorMessage(error),
      copyError: error instanceof AgentConversationCopyError
    })
)
