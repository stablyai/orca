import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { LinkedBotItem } from '../../../bots/items/worker-origin'
import { withWorkerStartNext } from '../../receipt-next'
import { noteTerminalFallbackOnItem } from './worker-chat-lineage'
import { withKeepOpenDefault } from './worker-keep-open-default'
import { withTerminalUsage } from './worker-start-terminal-usage'
import { carryArchivedResumeSession, withRestoredBranch } from './worker-start-archive-resume'
import type { WorkerStartInput } from './worker-start-input'

type Wrap = <T>(receipt: T) => T

/** A local start's answer: item note, next steps, link and Run, and its archived session carried. */
export function localWorkerStartReceipt(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  start: {
    receipt: WorkerStartReceipt
    params: WorkerStartInput
    checked: { itemUid: string; linkedItem: LinkedBotItem } | undefined
    chatLineage: boolean
    archived: Pick<WorkerStartInput, 'archivedResume'>
    withLink: Wrap
    withRun: Wrap
  }
): WorkerStartReceipt {
  const { receipt, params, checked } = start
  const note = {
    itemUid: checked?.itemUid,
    chatLineage: start.chatLineage,
    terminal: params.terminal
  }
  void noteTerminalFallbackOnItem(runtime, note, receipt).catch((error: unknown) => {
    console.warn('[orchestration] item fallback note failed', error)
  })
  const next = withKeepOpenDefault(runtime, params.worktree, withWorkerStartNext(receipt))
  const started = withTerminalUsage(runtime.parts.records, start.withLink(start.withRun(next)))
  carryArchivedResumeSession(db, started, start.archived.archivedResume)
  return checked && started && typeof started === 'object'
    ? { ...started, linkedItem: checked.linkedItem }
    : withRestoredBranch(started, start.archived.archivedResume?.branch)
}
