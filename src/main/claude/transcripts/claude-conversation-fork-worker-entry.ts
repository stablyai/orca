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
  /** The same chat cut back, not a new one: it keeps its schedules. */
  rewind?: true
  destinationDirectory: string
  temporaryPath: string
  title?: string
  /** A copy placed on another machine works in that machine's folder. */
  rewriteCwd?: string
}

async function fork(input: ClaudeConversationForkWork) {
  const { forkSession } = await import('@anthropic-ai/claude-agent-sdk')
  const entries: SessionStoreEntry[] = []
  const stream = createReadStream(input.sourcePath)
  try {
    for await (const line of readTranscriptLines(stream)) {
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
  let sourceKeepsSchedules = false
  const result = await forkSession(input.sourceSessionId, {
    upToMessageId: throughEntryId,
    ...(input.title ? { title: input.title } : {}),
    sessionStore: {
      load: async () => entries,
      append: async (key, copied) => {
        // Every fork, cut by checkpoint or by entry, leaves the source's schedules with the source.
        const schedules = input.rewind ? null : leaveSchedulesWithSource(entries, copied)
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
        await mkdir(input.destinationDirectory, { recursive: true })
        const destination = join(input.destinationDirectory, `${key.sessionId}.jsonl`)
        if (!(await parentTakesPublication(destination))) {
          throw new Error('The copy was canceled before it was published.')
        }
        const cwd = input.rewriteCwd
        await publishClaudeConversationTranscript(
          input.temporaryPath,
          destination,
          cwd
            ? kept.map((entry) => (typeof entry.cwd === 'string' ? { ...entry, cwd } : entry))
            : kept
        )
      }
    }
  })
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

// The parent removes a copy it gave up on, so it learns the path before the copy exists, or refuses it.
async function parentTakesPublication(destination: string): Promise<boolean> {
  const reply = once(parentPort!, 'message')
  parentPort?.postMessage({ publishing: destination })
  const [answer] = await reply
  return answer === 'publish'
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

signalHostedUtilityWorkerLoaded()
;(workerData.kind === 'recover' ? recover(workerData.filePath) : fork(workerData)).then(
  (result) => parentPort?.postMessage({ result }),
  (error) =>
    parentPort?.postMessage({
      error: errorMessage(error),
      ...(error instanceof AgentConversationNotCopiedError ? { notCopied: error.reason } : {})
    })
)
