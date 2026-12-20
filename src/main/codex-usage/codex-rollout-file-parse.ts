import { createReadStream } from 'node:fs'
import { basename } from 'node:path'
import {
  readJsonlFileSnapshot,
  releaseJsonlReadStream,
  sameJsonlFileSnapshot,
  type JsonlFileSnapshot
} from '../usage/source-input/jsonl/jsonl-file-snapshot'
import { visitJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import {
  openJsonlFileReader,
  validateJsonlFileReader,
  jsonlPhysicalFileId
} from '../usage/source-input/jsonl/jsonl-file-checkpoint'
import { createTranscriptLineFramer } from '../native-chat/transcript-streaming/transcript-stream-lines'
import {
  isDeterministicZstdDecodeError,
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../native-chat/transcript-streaming/transcript-zstd-decompression'
import { rolloutTwinPath } from '../codex/history/rollouts/codex-rollout-compressed-twin'
import { attributeCodexUsageEvent } from './codex-usage-event-attribution'
import type { UsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import {
  mayContainCodexUsage,
  parseCodexUsageRecord,
  type CodexUsageParseContext
} from './codex-usage-record-parser'
import { codexUsageAggregation } from './codex-usage-aggregation'
import {
  buildCodexRolloutResumeState,
  resolveCodexRolloutResume
} from './codex-rollout-resume-state'
import type {
  CodexUsageDailyAggregate,
  CodexUsageParsedEvent,
  CodexUsageParseResumeState,
  CodexUsagePersistedFile,
  CodexUsageProcessedFile,
  CodexUsageSession
} from './types'

const { finalizeSessions, mergeSessions, mergeDailyAggregates, sortDailyAggregates } =
  codexUsageAggregation

export type CodexRolloutParseOptions = {
  /** Suffix-only parse for a diverged legacy copied-session bridge. */
  legacySourceSkipBytes?: number
  canClaimEventKey?: (eventKey: string) => boolean
  commitEventKey?: (eventKey: string) => void
  /** Resume point verified by the caller, with the cached projection to extend. */
  resume?: { state: CodexUsageParseResumeState; previous: CodexUsagePersistedFile }
}

export async function getProcessedFileInfo(filePath: string): Promise<CodexUsageProcessedFile> {
  const fileStat = await readJsonlFileSnapshot(filePath)
  return processedFileInfo(filePath, fileStat)
}

function processedFileInfo(filePath: string, fileStat: JsonlFileSnapshot): CodexUsageProcessedFile {
  return {
    path: filePath,
    mtimeMs: fileStat.mtimeMs,
    size: fileStat.size,
    ctimeMs: fileStat.ctimeMs,
    physicalFileId: jsonlPhysicalFileId(fileStat)
  }
}

function defaultSessionId(filePath: string): string {
  return basename(isZstdTranscriptPath(filePath) ? rolloutTwinPath(filePath) : filePath, '.jsonl')
}

type CodexRolloutProjection = Pick<
  CodexUsagePersistedFile,
  'sessions' | 'dailyAggregates' | 'ownedEventKeys' | 'hasDeferredClaims'
>

const EMPTY_ROLLOUT_PROJECTION: CodexRolloutProjection = {
  sessions: [],
  dailyAggregates: [],
  ownedEventKeys: [],
  hasDeferredClaims: false
}

/** Shared claim/attribution for plain and compressed rollouts so their dedupe cannot drift. */
class CodexRolloutEventCollector {
  private readonly accumulator = codexUsageAggregation.createAccumulator()
  private readonly ownedEventKeys = new Set<string>()
  private hasDeferredClaims = false

  constructor(
    private readonly resolveWorktree: UsageWorktreeResolver,
    private readonly options: CodexRolloutParseOptions
  ) {}

  add(parsed: CodexUsageParsedEvent): void {
    // Deferred records still advance cumulative totals without retaining their copies.
    if (this.options.canClaimEventKey && !this.options.canClaimEventKey(parsed.eventKey)) {
      this.hasDeferredClaims = true
      return
    }
    this.ownedEventKeys.add(parsed.eventKey)
    const attributed = attributeCodexUsageEvent(parsed, this.resolveWorktree)
    if (attributed) {
      this.accumulator.add(attributed)
    }
  }

  /** Call only once the read is validated: discarded reads cannot claim keys that would hide records in another file. */
  commit(): CodexRolloutProjection {
    for (const eventKey of this.ownedEventKeys) {
      this.options.commitEventKey?.(eventKey)
    }
    return {
      ...this.accumulator.finalize(),
      ownedEventKeys: [...this.ownedEventKeys],
      hasDeferredClaims: this.hasDeferredClaims
    }
  }
}

function mergeRolloutProjections(
  previous: CodexUsagePersistedFile,
  appended: CodexRolloutProjection
): CodexRolloutProjection {
  const sessionsById = new Map<string, CodexUsageSession>()
  mergeSessions(sessionsById, previous.sessions)
  mergeSessions(sessionsById, appended.sessions)
  const dailyByKey = new Map<string, CodexUsageDailyAggregate>()
  mergeDailyAggregates(dailyByKey, previous.dailyAggregates)
  mergeDailyAggregates(dailyByKey, appended.dailyAggregates)
  return {
    sessions: finalizeSessions(sessionsById),
    dailyAggregates: sortDailyAggregates(dailyByKey),
    ownedEventKeys: [...new Set([...previous.ownedEventKeys, ...appended.ownedEventKeys])],
    hasDeferredClaims: previous.hasDeferredClaims || appended.hasDeferredClaims
  }
}

function createParseContext(
  filePath: string,
  options: CodexRolloutParseOptions
): CodexUsageParseContext {
  const resume = options.resume?.state
  if (resume) {
    return {
      sessionId: resume.sessionId,
      sessionCwd: resume.sessionCwd,
      currentCwd: resume.currentCwd,
      currentModel: resume.currentModel,
      currentTurnId: resume.currentTurnId,
      previousTotals: resume.previousTotals,
      totalOnlyBaselinePending: false
    }
  }
  return {
    sessionId: defaultSessionId(filePath),
    sessionCwd: null,
    currentCwd: null,
    currentModel: null,
    previousTotals: null,
    // A copied suffix lacks prefix context; its first total-only snapshot establishes the baseline.
    totalOnlyBaselinePending: (options.legacySourceSkipBytes ?? 0) > 0
  }
}

const LINE_FEED = 0x0a
const MIN_USAGE_PREFILTER_BYTES = 512

async function visitCompressedUsageLines(
  stream: AsyncIterable<Uint8Array>,
  visit: (line: string) => void
): Promise<void> {
  // Use the streaming decoder across chunks, including split UTF-8 characters.
  const framer = createTranscriptLineFramer((line) => {
    if (line.length < MIN_USAGE_PREFILTER_BYTES || mayContainCodexUsage(line)) {
      visit(line)
    }
  })
  let partial = false
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    let start = 0
    for (let end = bytes.indexOf(LINE_FEED); end !== -1; end = bytes.indexOf(LINE_FEED, start)) {
      if (partial) {
        framer.write(bytes.subarray(0, end + 1))
        partial = false
      } else if (
        end - start < MIN_USAGE_PREFILTER_BYTES ||
        mayContainCodexUsage(bytes.subarray(start, end))
      ) {
        visit(bytes.toString('utf8', start, end))
      }
      start = end + 1
    }
    if (start < bytes.length) {
      framer.write(start === 0 ? bytes : bytes.subarray(start))
      partial = true
    }
  }
  if (partial) {
    framer.end()
  }
}

async function parseCompressedCodexUsageFile(
  filePath: string,
  resolveWorktree: UsageWorktreeResolver,
  options: CodexRolloutParseOptions
): Promise<CodexUsagePersistedFile> {
  for (;;) {
    const initialStats = await readJsonlFileSnapshot(filePath)
    const context = createParseContext(filePath, options)
    const collector = new CodexRolloutEventCollector(resolveWorktree, options)
    let corrupt = false
    const raw = createReadStream(filePath)
    // Uncapped like the plain path: line streaming bounds memory, and a cap would drop big rollouts.
    const decoded = zstdTranscriptStream(raw)
    try {
      await visitCompressedUsageLines(decoded, (line) => {
        const parsed = parseCodexUsageRecord(line, context)
        if (parsed) {
          collector.add(parsed)
        }
      })
    } catch (error) {
      if (!isDeterministicZstdDecodeError(error)) {
        throw error
      }
      corrupt = true
    } finally {
      decoded.destroy()
      await releaseJsonlReadStream(raw)
    }
    if (!sameJsonlFileSnapshot(initialStats, await readJsonlFileSnapshot(filePath))) {
      continue
    }
    return {
      ...processedFileInfo(filePath, initialStats),
      ...(corrupt ? EMPTY_ROLLOUT_PROJECTION : collector.commit()),
      parseResumeState: null
    }
  }
}

export async function parseCodexUsageFile(
  filePath: string,
  resolveWorktree: UsageWorktreeResolver,
  options: CodexRolloutParseOptions = {}
): Promise<CodexUsagePersistedFile> {
  if (isZstdTranscriptPath(filePath)) {
    return parseCompressedCodexUsageFile(filePath, resolveWorktree, options)
  }
  let parseOptions = options
  for (;;) {
    const reader = await openJsonlFileReader(filePath)
    try {
      // Verification, parsing and checkpointing must all read the same opened file.
      if (
        parseOptions.resume &&
        (await resolveCodexRolloutResume(filePath, parseOptions.resume.previous, reader)) === null
      ) {
        parseOptions = { ...parseOptions, resume: undefined }
        continue
      }

      const legacySourceSkipBytes = parseOptions.legacySourceSkipBytes ?? 0
      const startOffset = parseOptions.resume?.state.parsedBytes ?? legacySourceSkipBytes
      const context = createParseContext(filePath, parseOptions)
      const collector = new CodexRolloutEventCollector(resolveWorktree, parseOptions)
      let parsedBytes = startOffset
      let resumeContext = context
      let partialTailProducedEvent = false

      await visitJsonlLinesFromOffset(
        filePath,
        startOffset,
        (line, endOffset, terminated) => {
          if (!terminated) {
            // The next scan rereads this tail, including its context changes.
            resumeContext = { ...context }
          }
          const parsed = parseCodexUsageRecord(line, context)
          if (terminated) {
            parsedBytes = endOffset
          } else if (parsed) {
            partialTailProducedEvent = true
          }
          if (parsed) {
            collector.add(parsed)
          }
        },
        reader
      )

      // A counted unterminated row would be counted again from the committed offset.
      const resumeStateSuppressed = partialTailProducedEvent || legacySourceSkipBytes > 0
      const parseResumeState = resumeStateSuppressed
        ? null
        : await buildCodexRolloutResumeState(
            filePath,
            parsedBytes,
            resumeContext,
            parseOptions.resume?.state.headDigest ?? null,
            reader
          )

      if (
        !(await validateJsonlFileReader(reader, parseOptions.resume?.state)) ||
        (parseOptions.resume && !resumeStateSuppressed && parseResumeState === null)
      ) {
        parseOptions = { ...parseOptions, resume: undefined }
        continue
      }

      await reader.handle.close()

      const appended = collector.commit()
      const previous = parseOptions.resume?.previous
      return {
        ...processedFileInfo(filePath, reader.stats),
        ...(previous ? mergeRolloutProjections(previous, appended) : appended),
        parseResumeState
      }
    } finally {
      await reader.handle.close()
    }
  }
}
