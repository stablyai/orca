import type { Stats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import type { LedgerLease } from '../rollouts/codex-session-ledger-cache'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  isRolloutTwinKeptFromStore
} from '../rollouts/codex-rollout-compressed-twin'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import {
  createCodexSessionAuditAppender,
  serializeCodexSessionAuditRecord,
  type CodexSessionBackfillAuditWriter
} from '../rollouts/codex-session-ledger-stream'
import {
  createCodexSessionBackfillDiagnosticEventId,
  createCodexSessionBackfillFileEventId,
  describeCodexSessionBackfillErrorCode,
  readCodexSessionBackfillAuditCoverage,
  type CodexSessionBackfillAuditCoverage
} from './codex-session-backfill-audit'
import type { CodexSessionBackfillSummary } from './codex-session-backfill-types'

const MAX_RECORDS = 500
const MAX_BYTES = 128 * 1024
const RUN_SUMMARY_TAIL_PROBE_BYTES = 16 * 1024

export type CodexSessionBackfillAuditPass = {
  appendRecord: CodexSessionBackfillAuditWriter
  recordExisting(
    summary: CodexSessionBackfillSummary,
    source: string,
    target: string,
    targetStat: Stats | null
  ): Promise<void>
  recordPublished(action: 'hardlink' | 'copy', source: string, target: string): Promise<void>
  recordDiagnostic(
    record: {
      action: 'copy-unsupported' | 'failed'
      source: string
      target: string
      error?: string
      linkError?: string
      errorCode?: string
      linkErrorCode?: string
    },
    sourceStat: Stats | null
  ): Promise<void>
  probeTargetOrSkip(
    summary: CodexSessionBackfillSummary,
    systemSessionsRoot: string,
    managedSessionFilePath: string,
    systemSessionFilePath: string
  ): Promise<boolean>
  release(): void
  flush(): Promise<void>
  finish(summary: CodexSessionBackfillSummary): Promise<void>
}

export async function createCodexSessionBackfillAuditPass(
  auditLogPath: string,
  canReplay = false
): Promise<CodexSessionBackfillAuditPass> {
  const committedFiles = new Set<string>()
  const committedDiagnostics = new Set<string>()
  let loaded: LedgerLease<CodexSessionBackfillAuditCoverage> | undefined
  const getCoverage = async (): Promise<CodexSessionBackfillAuditCoverage> => {
    loaded ??= await readCodexSessionBackfillAuditCoverage(auditLogPath)
    return loaded.value
  }
  const append = createCodexSessionAuditAppender(auditLogPath)
  let auditChanged = false
  const appendRecord: CodexSessionBackfillAuditWriter = async (record) => {
    const appended = await append(serializeCodexSessionAuditRecord(record))
    auditChanged ||= appended
    return appended
  }
  const records: string[] = []
  const threadIds = new Set<string>()
  const queuedIds = new Set<string>()
  let bytes = 0
  let failedPublications = 0

  async function flush(): Promise<void> {
    if (!records.length) {
      return
    }
    if (await append(records.length === 1 ? records[0] : records.join(''))) {
      auditChanged = true
      if (loaded) {
        for (const id of queuedIds) {
          committedFiles.add(id)
        }
      }
    } else {
      failedPublications += records.length
    }
    records.length = 0
    queuedIds.clear()
    threadIds.clear()
    bytes = 0
  }

  async function publish(
    action: 'existing' | 'hardlink' | 'copy',
    source: string,
    target: string,
    fileEventId?: string
  ): Promise<void> {
    const record = serializeCodexSessionAuditRecord({ action, source, target, fileEventId })
    const size = canReplay ? Buffer.byteLength(record) : 0
    const threadId = canReplay ? parseCodexRolloutThreadId(target)?.threadId : undefined
    // A partial retry must never make an older publication win for the same thread.
    if (bytes + size > MAX_BYTES || (threadId && threadIds.has(threadId))) {
      await flush()
    }
    records.push(record)
    bytes += size
    if (threadId) {
      threadIds.add(threadId)
    }
    if (fileEventId) {
      queuedIds.add(fileEventId)
    }
    if (!canReplay || records.length >= MAX_RECORDS || bytes >= MAX_BYTES) {
      await flush()
    }
  }

  const pass: CodexSessionBackfillAuditPass = {
    appendRecord,
    release() {
      loaded?.release?.()
      loaded = undefined
    },
    flush,
    async recordExisting(summary, source, target, targetStat): Promise<void> {
      summary.skippedExistingFiles += 1
      const coverage = await getCoverage()
      const fileEventId = targetStat
        ? createCodexSessionBackfillFileEventId(target, targetStat)
        : undefined
      if (
        fileEventId &&
        (coverage.fileEventIds.has(fileEventId) ||
          committedFiles.has(fileEventId) ||
          queuedIds.has(fileEventId))
      ) {
        return
      }
      await publish('existing', source, target, fileEventId)
    },
    async recordPublished(action, source, target): Promise<void> {
      const targetStat = await readCodexSessionTargetStat(target)
      await publish(
        action,
        source,
        target,
        targetStat ? createCodexSessionBackfillFileEventId(target, targetStat) : undefined
      )
    },
    async recordDiagnostic(record, sourceStat): Promise<void> {
      const coverage = await getCoverage()
      const diagnosticEventId = createCodexSessionBackfillDiagnosticEventId({
        ...record,
        sourceStat
      })
      if (
        coverage.diagnosticEventIds.has(diagnosticEventId) ||
        committedDiagnostics.has(diagnosticEventId)
      ) {
        return
      }
      if (await appendRecord({ ...record, diagnosticEventId })) {
        committedDiagnostics.add(diagnosticEventId)
      }
    },
    async probeTargetOrSkip(summary, systemSessionsRoot, source, target): Promise<boolean> {
      const plainTarget = target.replace(/\.zst$/, '')
      const compressedTarget = `${plainTarget}.zst`
      const plain = await readCodexSessionTargetStat(plainTarget)
      const compressed = plain ? null : await readCodexSessionTargetStat(compressedTarget)
      // A rollout resumed after its `.zst` was published holds turns the `.zst` lacks, so it joins.
      if (
        plain ||
        (compressed &&
          (source.endsWith(COMPRESSED_ROLLOUT_SUFFIX) ||
            (await isRolloutTwinKeptFromStore(source, plainTarget).catch(() => true))))
      ) {
        await pass.recordExisting(
          summary,
          source,
          plain ? plainTarget : compressedTarget,
          plain ?? compressed
        )
        return true
      }
      const archivedRoot = join(dirname(systemSessionsRoot), 'archived_sessions')
      const name = basename(source).replace(/\.zst$/, '')
      const checks = await Promise.all(
        [join(archivedRoot, name), join(archivedRoot, `${name}.zst`)].map((p) =>
          lstat(p).then(
            () => 'archived' as const,
            (error: unknown) => (isDefinitiveAbsence(error) ? ('absent' as const) : { error })
          )
        )
      )
      if (checks.includes('archived')) {
        summary.skippedArchivedFiles = (summary.skippedArchivedFiles ?? 0) + 1
        return true
      }
      const failed = checks.find((c): c is { error: unknown } => typeof c === 'object')
      if (!failed) {
        return false
      }
      summary.failedFiles += 1
      await pass.recordDiagnostic(
        {
          action: 'failed',
          source,
          target,
          error: failed.error instanceof Error ? failed.error.message : String(failed.error),
          errorCode: describeCodexSessionBackfillErrorCode(failed.error)
        },
        await readCodexSessionTargetStat(source)
      )
      return true
    },
    async finish(summary): Promise<void> {
      await flush()
      summary.failedHealAuditRecords += failedPublications
      if (auditChanged) {
        await appendRecord({ action: 'run-summary', ...summary })
        return
      }
      if (!loaded && (await tailHasRunSummaryRecord(auditLogPath))) {
        return
      }
      const coverage = await getCoverage()
      if (!coverage.hasRunSummary) {
        await appendRecord({ action: 'run-summary', ...summary })
      }
    }
  }
  return pass
}

async function tailHasRunSummaryRecord(auditLogPath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(auditLogPath, 'r')
    const { size } = await handle.stat()
    if (size <= 0) {
      return false
    }
    const readLength = Math.min(size, RUN_SUMMARY_TAIL_PROBE_BYTES)
    const offset = size - readLength
    const buf = Buffer.allocUnsafe(readLength)
    const { bytesRead } = await handle.read(buf, 0, readLength, offset)
    const text = buf.toString('utf-8', 0, bytesRead)
    // Skip the first line if we started mid-file so we only parse complete JSON records.
    const startIndex = offset > 0 ? text.indexOf('\n') + 1 : 0
    if (offset > 0 && startIndex === 0) {
      return false
    }
    for (const line of text.slice(startIndex).split('\n')) {
      if (!line.includes('run-summary') && !line.includes('\\u')) {
        continue
      }
      try {
        const parsed: unknown = JSON.parse(line)
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          (parsed as Record<string, unknown>).action === 'run-summary'
        ) {
          return true
        }
      } catch {
        // Ignore torn or non-JSON lines in tail probe; caller falls back to full scan.
      }
    }
    return false
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** A broken symlink at the target still counts as taken. */
export async function readCodexSessionTargetStat(entryPath: string): Promise<Stats | null> {
  try {
    return await lstat(entryPath)
  } catch {
    return null
  }
}
