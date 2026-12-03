import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { ParallelView } from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import { PIPELINE_PARALLEL_METHODS } from '../../../../shared/rpc-contract/pipeline-v3-parallel-params'
import { callPipelineRpc } from './pipeline-api'
import { PipelineStatusBadge } from './PipelineStatusBadge'

type BranchAttempt = NonNullable<ParallelView['branches'][number]['attempt']>
type BranchAction = 'accept' | 'retry' | 'stop'

async function submitBranchAction(
  attempt: BranchAttempt,
  kind: BranchAction,
  runtimeId: string,
  revision: number
) {
  const snapshot = await callPipelineRpc<ParallelView>(PIPELINE_PARALLEL_METHODS.snapshot, {
    codec: 'canonical-json@1',
    jsonText: JSON.stringify({ scope: attempt.scope, expectedRuntimeId: runtimeId })
  })
  if (!snapshot.branches.some((branch) => branch.attempt?.attemptId === attempt.attemptId)) {
    throw new Error('pipeline_parallel_attempt_changed')
  }
  await callPipelineRpc(PIPELINE_PARALLEL_METHODS.preserve, {
    codec: 'canonical-json@1',
    jsonText: JSON.stringify({
      expectedRuntimeId: runtimeId,
      attempt,
      disposition: { kind, decisionId: createNonSecureContextUuid() },
      expectedRevision: snapshot.revision,
      expectedRunRevision: revision
    })
  })
}

export function PipelineWorkflowBranches({
  parallel,
  revision,
  runtimeId,
  canAct,
  allowRetry,
  onChange
}: {
  parallel: ParallelView
  revision: number
  runtimeId: string
  canAct: boolean
  allowRetry: boolean
  onChange: () => void
}) {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function choose(attempt: BranchAttempt, kind: BranchAction) {
    setBusy(true)
    setError('')
    try {
      await submitBranchAction(attempt, kind, runtimeId, revision)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      setError(
        [
          'pipeline_parallel_attempt_changed',
          'pipeline_parallel_revision_conflict',
          'pipeline_revision_conflict'
        ].includes(reason)
          ? t(
              'pipelines.canvas.branchChanged',
              'The branch changed. Review the current attempt and try again.'
            )
          : reason === 'pipeline_parallel_stop_unconfirmed'
            ? t(
                'pipelines.canvas.branchStopUnknown',
                'Orca could not confirm the stop. Inspect the pinned Dispatch or try stopping it again.'
              )
            : reason
      )
    }
    setBusy(false)
    onChange()
  }
  return (
    <div className="space-y-2">
      <ul className="space-y-2 text-sm">
        {parallel.branches
          .filter(({ selected, state }) => selected || state === 'unknown')
          .map(({ key, state, kind, attempt, attemptNumber, agent, evidence }) => (
            <li key={key} className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="break-all">{key}</span>
                <div className="flex flex-wrap items-center gap-2">
                  {canAct && attempt && agent?.awaitingApproval && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void choose(attempt, 'accept')}
                    >
                      {t('pipelines.canvas.acceptAgentBranch', 'Accept branch')}
                    </Button>
                  )}
                  {canAct && attempt && kind === 'agent' && state === 'unknown' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void choose(attempt, 'stop')}
                    >
                      {t('pipelines.canvas.stopAgentBranch', 'Stop branch')}
                    </Button>
                  )}
                  {canAct &&
                    attempt &&
                    allowRetry &&
                    state === 'failed' &&
                    evidence.length > 0 &&
                    (attemptNumber ?? 1) < 3 && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void choose(attempt, 'retry')}
                      >
                        {t('pipelines.canvas.retryBranch', 'Retry branch')}
                      </Button>
                    )}
                  <PipelineStatusBadge
                    state={
                      agent?.awaitingApproval
                        ? 'waiting_owner'
                        : state === 'complete'
                          ? 'completed'
                          : state === 'unknown'
                            ? 'reconciliation_required'
                            : state
                    }
                  />
                </div>
              </div>
              {canAct && kind === 'agent' && state === 'unknown' && (
                <p className="text-xs text-muted-foreground">
                  {agent
                    ? t(
                        'pipelines.canvas.agentBranchPinned',
                        'Waiting for the native result from Dispatch {{dispatchId}}. Stop the branch to request a confirmed stop.',
                        { dispatchId: agent.dispatchId }
                      )
                    : t(
                        'pipelines.canvas.agentBranchDispatchUnknown',
                        'The Chat dispatch is unconfirmed. Refresh to check this attempt or request a confirmed stop.'
                      )}
                </p>
              )}
            </li>
          ))}
      </ul>
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
