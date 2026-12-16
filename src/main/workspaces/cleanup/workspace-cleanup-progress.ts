import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import type {
  WorkspaceCleanupRun,
  WorkspaceCleanupRunTrigger
} from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import {
  sidecarSnapshotFile,
  withSidecarSnapshotQueue,
  writeSidecarSnapshot
} from '../../filesystem/sidecar-snapshot-file'
import {
  WORKSPACE_CLEANUP_EVIDENCE_VERSION,
  WorkspaceCleanupEvidenceRowSchema
} from '../../ipc/workspace-cleanup/workspace-cleanup-evidence-entry'
import {
  WorkspaceCleanupGitEvidenceReuse,
  type WorkspaceCleanupGitEvidencePass
} from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import { reusesEvidence, ScheduledCleanupPacer } from './workspace-cleanup-run-schedule'

const FILE_NAME = 'orca-workspace-cleanup-progress.json'
const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_ROWS = 5_000

const ProgressSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(WORKSPACE_CLEANUP_EVIDENCE_VERSION),
    lastRun: z.object({ startedAt: z.number(), finishedAt: z.number() }).nullable(),
    readBudget: z.unknown(),
    rows: z.array(z.unknown()).max(MAX_ROWS)
  })
)

type LastRun = Pick<WorkspaceCleanupRun, 'startedAt' | 'finishedAt'>

/** The runner's kept-row evidence and pace, saved so a restart resumes them. Advisory: every removal re-reads Git. */
export class WorkspaceCleanupProgress {
  private readonly evidence = new WorkspaceCleanupGitEvidenceReuse()
  private readonly pacer = new ScheduledCleanupPacer()
  private readonly file: string
  private loading: Promise<LastRun | null> | null = null
  private lastRun: LastRun | null = null

  constructor(
    directory: string,
    private readonly signal: AbortSignal
  ) {
    this.file = sidecarSnapshotFile(directory, FILE_NAME)
  }

  /** Restores the file once and answers its last completed run; a missing or bad file answers null. */
  load(): Promise<LastRun | null> {
    return (this.loading ??= this.restore().catch(() => null))
  }

  async beginPass(
    trigger: WorkspaceCleanupRunTrigger,
    now: number
  ): Promise<WorkspaceCleanupGitEvidencePass> {
    await this.load()
    return this.evidence.beginPass(this.pacer.passOptions(trigger, now))
  }

  async measureRun(run: () => Promise<{ error?: string }>): Promise<number> {
    const ranMs = await this.pacer.measureRun(run)
    void this.save()
    return ranMs
  }

  hasBacklog(): boolean {
    return this.evidence.hasBacklog()
  }

  nextDelayMs(ranMs: number): number {
    return this.pacer.nextDelayMs(ranMs, this.hasBacklog())
  }

  /** A run that ended in an error read only part of the fleet, so it earns no idle time. */
  noteRun(run: WorkspaceCleanupRun): void {
    if (run.error === undefined) {
      this.lastRun = { startedAt: run.startedAt, finishedAt: run.finishedAt }
    }
    // A scheduled run saves in measureRun, once its pace is recorded.
    if (!reusesEvidence(run.trigger)) {
      void this.save()
    }
  }

  private async restore(): Promise<LastRun | null> {
    const { buffer } = await readNodeFileWithinLimit(this.file, MAX_FILE_BYTES, {
      regularFileOnly: true
    })
    const { lastRun, readBudget, rows } = ProgressSchema.parse(JSON.parse(buffer.toString('utf8')))
    const now = Date.now()
    if (lastRun && (lastRun.startedAt > lastRun.finishedAt || lastRun.finishedAt > now)) {
      return null
    }
    // One malformed row costs only its own re-read.
    const validRows = rows.flatMap(
      (row) => WorkspaceCleanupEvidenceRowSchema.safeParse(row).data ?? []
    )
    this.evidence.restore(validRows, now)
    this.pacer.restore(readBudget)
    this.lastRun = lastRun
    return lastRun
  }

  private async save(): Promise<void> {
    const payload = {
      version: WORKSPACE_CLEANUP_EVIDENCE_VERSION,
      lastRun: this.lastRun,
      readBudget: this.pacer.snapshot(),
      rows: this.evidence.snapshot().slice(0, MAX_ROWS)
    }
    try {
      await withSidecarSnapshotQueue(this.file, async () => {
        // A run cancelled at quit is not progress.
        if (!this.signal.aborted) {
          await writeSidecarSnapshot(this.file, payload)
        }
      })
    } catch (error) {
      console.error('[workspace-cleanup] Could not save the cleanup progress', error)
    }
  }
}
