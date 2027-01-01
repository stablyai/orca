import { retryWindowsFileOperationAsync } from '#shared/file-write/windows-retry-file-operations'
import { randomUUID } from 'node:crypto'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { projectSavedChatContextItems } from '../../conversation-context/agent-session-saved-prompt-text'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionContinuationContext } from '#shared/agent-session/agent-session-wire'
import { buildAgentSessionHandoffContext } from '#shared/native-chat/transcript/agent-session-handoff-context'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { projectStructuredAgentSessionMessages } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { formatWorkerTranscriptMessage } from '#shared/native-chat/transcript/worker-transcript-text'
import { toLinuxPath } from '#shared/file-access/wsl-paths'
import {
  agentSessionContextSnapshotRoot,
  stageAgentSessionContextSnapshot,
  writeAgentSessionContextSnapshot
} from '../../conversation-context/agent-session-context-snapshots'
import type {
  JournalContinuationContext,
  JournalContinuedPayload
} from '../../agent-session-journal/journal-reads'
import { MAX_CONTINUATION_EXCERPTS } from '../../agent-session-journal/journal-reads'
import {
  ContinuedTranscriptMarkers,
  continuedFileText,
  continuedTranscriptPayload,
  readContinuedFileExcerpt,
  readMissingContinuedExcerpts
} from '../../conversation-context/agent-session-continued-transcript'
import { ensureOwnedTempStagingRoot } from '../../../filesystem/owned-temp-staging-root'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'

// One export per database leaves a reader free even with a fork and conversion pinned.
const exportsByDatabase = new Map<string, Promise<void>>()

export function continuationContextReader(
  deps: StructuredAgentSessionHostDeps,
  conversation: (id: string) => Promise<StructuredAgentSessionHostSession>
) {
  return async (input: {
    sessionId: string
    workspaceId: string
    expectedCursor: AgentJournalCursor
  }): Promise<AgentSessionContinuationContext> => {
    const sourceConversation = () => {
      const record = deps.store.getConversation(input.sessionId)
      return record?.location.workspaceId === input.workspaceId &&
        record.location.executionHostId === LOCAL_EXECUTION_HOST_ID
        ? record
        : null
    }
    if (!sourceConversation()) {
      return { status: 'superseded' }
    }
    // Both hand-off callers fall back to the visible transcript after 30 seconds.
    const deadline = Date.now() + 30_000
    const { journal } = await conversation(input.sessionId)
    const { stateDirectory } = journal
    const result = await runKeyedSerializedOperation(
      exportsByDatabase,
      stateDirectory,
      async () => {
        if (Date.now() >= deadline) {
          throw new Error('Chat context export timed out')
        }
        if (!sourceConversation()) {
          return { status: 'superseded' } as const
        }
        return stageAgentSessionContextSnapshot(
          stateDirectory,
          input.sessionId,
          async (path, spillPath) => {
            const snapshot = await journal.reads.continuationTranscript({
              path,
              spillPath,
              stateDirectory,
              deadline,
              expectedCursor: input.expectedCursor
            })
            if (Date.now() >= deadline) {
              throw new Error('Chat context export timed out')
            }
            return sourceConversation() ? snapshot : { status: 'superseded' }
          }
        )
      }
    )
    const record = sourceConversation()
    if (!record || result.status === 'superseded') {
      return { status: 'superseded' }
    }
    return record.location.wslDistro && result.transcriptPath
      ? { ...result, transcriptPath: toLinuxPath(result.transcriptPath) }
      : result
  }
}

export async function writeContinuationContext({
  context,
  journal,
  sessionId,
  wslDistro,
  spillPath,
  writeSnapshot = writeAgentSessionContextSnapshot,
  allowExcerpt,
  maxSnapshotBytes,
  signal
}: {
  context: JournalContinuationContext
  journal: {
    readonly stateDirectory: string
    readonly reads: Pick<
      StructuredAgentSessionHostSession['journal']['reads'],
      'continuationSpill' | 'continuationExcerpts'
    >
  }
  sessionId: string
  wslDistro: string | null
  spillPath?: string
  writeSnapshot?: typeof writeAgentSessionContextSnapshot
  allowExcerpt?: true
  maxSnapshotBytes?: number
  signal?: AbortSignal
}): Promise<AgentSessionContinuationContext> {
  signal?.throwIfAborted()
  const { stateDirectory } = journal
  // A large tool output or patch arrives as an excerpt; its whole text streams into the file.
  const markers = new ContinuedTranscriptMarkers()
  const items = [...context.items]
  const excerptStart = Math.max(0, context.continued.length - MAX_CONTINUATION_EXCERPTS)
  const emptyExcerptIndices = new Set<number>()
  context.continued.forEach((part, index) => {
    const current = items[part.index]
    if (index >= excerptStart && continuedTranscriptPayload(current)?.head === '') {
      emptyExcerptIndices.add(index)
    }
    items[part.index] = markers.mark(current, index)
  })
  const messages = projectStructuredAgentSessionMessages(
    items,
    [],
    context.submissions,
    projectSavedChatContextItems
  )
  const continued = context.continued.length > 0
  const formatted = messages.flatMap((message) => formatWorkerTranscriptMessage(message) ?? [])
  if (!continued && !formatted.some((message) => message.trim())) {
    return { status: 'current', capturedText: '' }
  }
  const buildCapturedText = (spilledExcerpts?: ReadonlyMap<number, string>) =>
    buildAgentSessionHandoffContext(
      continued ? markers.excerpts(messages, spilledExcerpts) : messages
    )
  // Only bounded catch-up may join the transcript in memory. Full handoffs stream it.
  const text = allowExcerpt ? formatted.join('\n\n') : undefined
  if (text !== undefined && maxSnapshotBytes !== undefined) {
    const estimatedBytes =
      Buffer.byteLength(text, 'utf8') + context.continued.reduce((sum, part) => sum + part.bytes, 0)
    if (estimatedBytes > maxSnapshotBytes) {
      return {
        status: 'current',
        capturedText: buildCapturedText(
          await readMissingContinuedExcerpts(context, journal.reads, signal)
        ),
        ...(context.truncated ? { truncated: true } : {})
      }
    }
  }
  // Spills not yet streamed and removed.
  const spills = new Set<string>()
  const spilledExcerpts = new Map<number, string>()
  let prepared: Promise<void> | undefined
  const snapshotRoot = agentSessionContextSnapshotRoot(stateDirectory)
  // Apart from published snapshots, so the crash sweep visits only spills.
  const spillRoot = join(snapshotRoot, 'spills')
  // One extraction per text, streamed from a private file.
  const spill = async (part: JournalContinuedPayload, trimEnd: boolean, index: number) => {
    signal?.throwIfAborted()
    if (!spillPath) {
      // Checked and swept once per export, before its first spill.
      prepared ??= (async () => {
        if (
          !(await ensureOwnedTempStagingRoot(snapshotRoot)) ||
          !(await ensureOwnedTempStagingRoot(spillRoot))
        ) {
          throw new Error('Chat context snapshot folder is not private')
        }
        await removeStaleSpills(spillRoot)
      })()
      await prepared
    }
    signal?.throwIfAborted()
    const path = spillPath ?? join(spillRoot, `${randomUUID()}.spill`)
    spills.add(path)
    activeSpills.add(path)
    const { itemId, revision, field } = part
    // One extraction at a time per process or worker: each can hold a whole stored text in the reader.
    const bytes = await runKeyedSerializedOperation(spillQueue, 'spill', () => {
      const extract = () => {
        signal?.throwIfAborted()
        return journal.reads.continuationSpill({ itemId, revision, field, path })
      }
      return spillPath ? retryWindowsFileOperationAsync(extract) : extract()
    })
    if (bytes === null) {
      throw new ContinuedPayloadSuperseded()
    }
    if (emptyExcerptIndices.has(index)) {
      signal?.throwIfAborted()
      spilledExcerpts.set(index, await readContinuedFileExcerpt(path))
    }
    return continuedFileText(path, trimEnd, async () => {
      // A failed removal leaves the file to the export's cleanup, then to a later sweep.
      await retryWindowsFileOperationAsync(() => rm(path, { force: true }))
      spills.delete(path)
      activeSpills.delete(path)
    })
  }
  let path: string
  try {
    signal?.throwIfAborted()
    // Both outputs describe this stopping point, even if the conversation changes during the write.
    path = await writeSnapshot(
      stateDirectory,
      sessionId,
      continued || text === undefined
        ? markers.transcript(formatted, (index, trimEnd) =>
            spill(context.continued[index], trimEnd, index)
          )
        : text
    )
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    if (allowExcerpt) {
      return {
        status: 'current',
        capturedText: buildCapturedText(spilledExcerpts),
        ...(context.truncated ? { truncated: true } : {})
      }
    }
    if (error instanceof ContinuedPayloadSuperseded) {
      return { status: 'superseded' }
    }
    throw error
  } finally {
    try {
      await Promise.all([...spills].map((spilled) => rm(spilled, { force: true })))
    } finally {
      // Released either way, so a file whose removal failed can be swept once stale.
      for (const spilled of spills) {
        activeSpills.delete(spilled)
      }
    }
  }
  return {
    status: 'current',
    capturedText: buildCapturedText(spilledExcerpts),
    transcriptPath: wslDistro ? toLinuxPath(path) : path,
    ...(context.truncated ? { truncated: true } : {})
  }
}

class ContinuedPayloadSuperseded extends Error {}

const spillQueue = new Map<string, Promise<void>>()
// Spills of exports still running, however long one sleeps; the sweep leaves them.
const activeSpills = new Set<string>()
// An unowned spill this old was left by a crash.
const STALE_SPILL_MS = 60 * 60 * 1000

async function removeStaleSpills(root: string): Promise<void> {
  const names = await readdir(root).catch(() => [])
  for (const name of names.filter((entry) => entry.endsWith('.spill'))) {
    const path = join(root, name)
    if (activeSpills.has(path)) {
      continue
    }
    const modified = await stat(path).then(
      (info) => info.mtimeMs,
      () => Date.now()
    )
    if (Date.now() - modified > STALE_SPILL_MS) {
      await rm(path, { force: true })
    }
  }
}
