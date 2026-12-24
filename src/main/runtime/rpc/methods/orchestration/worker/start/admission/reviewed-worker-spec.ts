import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { WorkerStartInput, LocalWorkerStartRequest } from '../worker-start-input'
import { workerStartOptions } from '../../../../../../orchestration/workers/launch/worker-launch-observation'

export function withWorkerReview(
  params: WorkerStartInput,
  db: LocalWorkerStartRequest['db'],
  indirect: boolean
): WorkerStartInput {
  if (params.retryOf && params.task) {
    const previous = db.getDispatchContextById(params.retryOf)
    const worker =
      previous?.task_id === params.task ? db.getWorkerDispatch(params.retryOf) : undefined
    if (worker && workerStartOptions(worker.start_options).reviewBeforeDone === true) {
      if (params.on || params.terminal || indirect) {
        throw new OrchestrationError(
          'invalid_argument',
          'Retry this reviewed task on the original host with a fresh agent.',
          { effectsApplied: false }
        )
      }
      return { ...params, reviewBeforeDone: true }
    }
  }
  if (!params.reviewBeforeDone) {
    return params
  }
  return { ...params, spec: reviewedWorkerSpec(params, indirect) }
}

function reviewedWorkerSpec(params: WorkerStartInput, indirect: boolean): string {
  if (
    indirect ||
    params.on ||
    params.terminal ||
    !params.spec?.trim() ||
    !params.agent ||
    params.task ||
    params.retryOf
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      '--review-before-done requires a fresh --spec and --agent on the Run home. No worker started.',
      { effectsApplied: false }
    )
  }
  return `${params.spec}

=== REVIEW BEFORE DONE ===
Own the result. Resolve routine feedback here, within the original scope and permissions.
Ask only for a missing decision or authority; continue independent work meanwhile.
This task requests helper workers. After all edits and other helpers finish, freeze the candidate
and start one fresh read-only helper in this workspace using the sub-dispatch command.
Give it the acceptance criteria and the exact list of candidate files. For regular files, both of you
run from the same directory. After checking the frozen candidate the reviewer sends worker_done
with evidence and --phase review-pass --review-files <relative-paths-csv> (or review-revise).
You must use --phase reviewed --review-files with the same paths. Each CLI hashes the named files.
For commits or changes including deletions, independently verify the full Git commit ID or SHA-256
manifest digest instead. Use --phase review-pass:<id> or review-revise:<id> (lowercase hex),
then --phase reviewed:<id> for the lead.
The review task can succeed while finding defects. On revise, fix them here and request a fresh
review. Allow at most two repair rounds. Do not ask the coordinator to relay routine findings.
For success, verify the candidate is unchanged before sending your worker_done.
A review_required error leaves this task open. Read your helper mail, do not poll or blindly resend.
If blocked or still failing after the repair budget, report --outcome failed with evidence.
No review authorizes a new side effect, publication, or spending.`
}
