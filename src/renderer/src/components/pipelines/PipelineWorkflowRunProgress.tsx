import { PipelineWorkflowBranches } from './PipelineWorkflowBranches'
import { useEffect, useMemo, useState } from 'react'
import type { z } from 'zod'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { PipelineV2StatusResult } from '../../../../shared/pipelines/v2/pipeline-v2-public-results'
import type { PipelineJsonObject } from '../../../../shared/pipelines/v3/canonical-json'
import { WORKFLOW_COMMAND_OPERATION } from '../../../../shared/pipelines/v3/workflow-command-definition'
import type { PipelineDecisionRecord } from '../../../../shared/pipelines/v3/pipeline-decision-record'
import {
  isWorkflowCompositionRun,
  workflowCommandStage
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import type { ParallelView } from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import type { PublicOperationReceipt } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import {
  PIPELINE_OPERATION_METHOD,
  PipelineOperationReceiptResult
} from '../../../../shared/rpc-contract/pipeline-v3-operation-params'
import type {
  WorkflowPreviewResult,
  WorkflowRunPin
} from '../../../../shared/pipelines/v3/workflow-preview'
import { callPipelineRpc } from './pipeline-api'
import { PipelineCanvasDiagram } from './PipelineCanvasDiagram'
import { PipelineStatusBadge } from './PipelineStatusBadge'
import { subscribePipelineRunChanges } from './pipeline-run-events'
import { pipelineRunReasonLabel } from './pipeline-run-labels'
import { readPipelineRunVisits } from './pipeline-run-read'
import { projectCanvasDocument } from './workflow-canvas-document'
import { projectWorkflowGraph } from './workflow-canvas-graph'
import { PipelineWorkflowRunOwnerDecision } from './PipelineWorkflowRunOwnerDecision'

export type WorkflowRunReceipt = WorkflowRunPin & {
  runId: string
  state: string
  revision: number
  outputs?: PipelineJsonObject
  decisions?: PipelineDecisionRecord[]
  agents?: { edgeId: string }[]
  joins?: { edgeId: string }[]
  parallel?: ParallelView
  operations?: {
    stageId: string
    invocationId: string
    effectId: string
    branchKey?: string
    workspaceInstanceId?: string
  }[]
}

async function readRun({
  runId,
  projectId,
  instanceId,
  runtimeId,
  plan
}: {
  runId: string
  projectId: string
  instanceId: string
  runtimeId: string
  plan: WorkflowPreviewResult['plan']
}) {
  const scope = { projectId, expectedRuntimeId: runtimeId }
  const pinned = { ...scope, id: runId, expectedInstanceId: instanceId }
  const { runtimeId: statusRuntimeId, ...status } = await callPipelineRpc<PipelineV2StatusResult>(
    'pipeline.v2.status',
    pinned
  )
  const { run } = status
  const [{ runtimeId: runRuntimeId, ...receipt }, visits] = await Promise.all([
    callPipelineRpc<WorkflowRunReceipt>('pipeline.v3.run.status', { ...scope, runId }),
    readPipelineRunVisits(pinned, run.revision)
  ])
  if (
    statusRuntimeId !== runtimeId ||
    runRuntimeId !== runtimeId ||
    receipt.runId !== run.id ||
    receipt.revision !== run.revision
  ) {
    throw new Error('pipeline_snapshot_changed')
  }
  const commands: {
    stageId: string
    branchKey?: string
    receipt: z.infer<typeof PublicOperationReceipt>
  }[] = []
  for (const operation of receipt.operations ?? []) {
    if (
      !plan.stages.some((stage) => stage.id === operation.stageId && workflowCommandStage(stage))
    ) {
      continue
    }
    const { runtimeId: receiptRuntimeId, ...response } = await callPipelineRpc(
      PIPELINE_OPERATION_METHOD.receipt,
      {
        projectId,
        hostId: run.workspace.hostId,
        workspaceInstanceId: operation.workspaceInstanceId ?? instanceId,
        runId,
        invocationId: operation.invocationId,
        effectId: operation.effectId
      }
    )
    if (receiptRuntimeId !== runtimeId) {
      throw new Error('pipeline_snapshot_changed')
    }
    const { receipt: command } = PipelineOperationReceiptResult.parse(response)
    if (command?.identity.operation.id === WORKFLOW_COMMAND_OPERATION) {
      commands.push({
        stageId: operation.stageId,
        branchKey: operation.branchKey,
        receipt: command
      })
    }
  }
  return { run, status, runtimeId, receipt, visits, commands }
}

type RunRead = Awaited<ReturnType<typeof readRun>>

export function PipelineWorkflowRunProgress({
  initial,
  plan,
  projectId,
  instanceId,
  runtimeId,
  onNewRun
}: {
  initial: WorkflowRunReceipt
  plan: WorkflowPreviewResult['plan']
  projectId: string
  instanceId: string
  runtimeId: string
  onNewRun?: () => void
}) {
  const t = useTranslate()
  const [view, setView] = useState<'graph' | 'timeline' | 'json'>('graph')
  const [read, setRead] = useState<RunRead>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const runId = initial.runId
  const graph = useMemo(() => {
    const canvas = projectCanvasDocument({ plan })
    return canvas && projectWorkflowGraph(canvas)
  }, [plan])

  useEffect(() => {
    let current = true
    let reading = false
    let pending = false
    async function refresh() {
      pending = true
      if (reading) {
        return
      }
      reading = true
      while (current && pending) {
        pending = false
        for (let attempt = 0; current && attempt < 3; attempt++) {
          try {
            const result = await readRun({
              runId,
              projectId,
              instanceId,
              runtimeId,
              plan
            })
            if (current) {
              setRead(result)
              setError('')
            }
            break
          } catch (cause) {
            const message = cause instanceof Error ? cause.message : String(cause)
            if (message === 'pipeline_snapshot_changed' && attempt < 2) {
              continue
            }
            if (current) {
              setError(message)
            }
            break
          }
        }
      }
      reading = false
    }
    const detach = subscribePipelineRunChanges(
      (event) => {
        if (
          event.type === 'reconnect' ||
          (event.type === 'pipelinesChanged' &&
            event.runId === runId &&
            event.projectId === projectId &&
            event.instanceId === instanceId)
        ) {
          void refresh()
        }
      },
      () => {}
    )
    void refresh()
    return () => {
      current = false
      detach()
    }
  }, [runId, projectId, instanceId, runtimeId, plan, retry])

  const receipt = read?.receipt ?? initial
  const stageStates = new Map(read?.visits.map((visit) => [visit.stageId, visit.state]))
  const taken = new Set([
    ...(receipt.decisions ?? []).flatMap(({ decision }) =>
      decision.kind !== 'hold' && decision.edgeId ? [decision.edgeId] : []
    ),
    ...(receipt.agents ?? []).map(({ edgeId }) => edgeId),
    ...(receipt.joins ?? []).map(({ edgeId }) => edgeId)
  ])
  const traversedEdges = new Set(
    graph?.nodes.flatMap(({ arcs }) => arcs.filter(({ id }) => taken.has(id)).map(({ key }) => key))
  )
  const reason = pipelineRunReasonLabel(read?.run.reason, t)
  const labels: Record<typeof view, string> = {
    graph: t('pipelines.canvas.runGraph', 'Graph'),
    timeline: t('pipelines.canvas.runTimeline', 'Timeline'),
    json: t('pipelines.canvas.runJson', 'Run JSON')
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2" role="status">
          <PipelineStatusBadge state={receipt.state} />
          <span className="text-xs text-muted-foreground">
            {t('pipelines.canvas.runRevision', 'Revision {{revision}}', {
              revision: receipt.revision
            })}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={() => setRetry((count) => count + 1)}>
            {t('pipelines.canvas.refreshRun', 'Refresh run status')}
          </Button>
          {onNewRun &&
            read &&
            !error &&
            (receipt.state === 'completed' || receipt.state === 'failed') && (
              <Button size="sm" variant="outline" onClick={onNewRun}>
                {t('pipelines.command.newRun', 'New run')}
              </Button>
            )}
        </div>
      </div>
      {receipt.parallel && (
        <PipelineWorkflowBranches
          parallel={receipt.parallel}
          revision={receipt.revision}
          runtimeId={runtimeId}
          canAct={
            isWorkflowCompositionRun(runId) &&
            (receipt.state === 'running' || receipt.state === 'paused') &&
            receipt.parallel.scope.visitId === read?.run.currentVisitId
          }
          allowRetry={plan.stages.some(
            (stage) =>
              stage.id === receipt.parallel?.scope.stageId &&
              (stage.kind === 'parallel' || stage.kind === 'foreach') &&
              stage.join.onFailure === 'hold'
          )}
          onChange={() => setRetry((value) => value + 1)}
        />
      )}
      {reason && <p className="break-words text-sm">{reason}</p>}
      {read?.run.waitReason === 'owner_gate' && read.run.pendingDecision && (
        <PipelineWorkflowRunOwnerDecision
          read={read}
          scope={{ runId, projectId, workspaceInstanceId: instanceId }}
          allowRework={!isWorkflowCompositionRun(runId) && !receipt.parallel}
          plan={plan}
          onSettled={() => setRetry((value) => value + 1)}
        />
      )}
      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {t('pipelines.canvas.runReadFailed', 'Could not refresh execution details. {{error}}', {
            error
          })}
        </p>
      )}
      <nav
        aria-label={t('pipelines.canvas.runViews', 'Run views')}
        className="flex gap-1 border-b pb-2"
      >
        {(['graph', 'timeline', 'json'] as const).map((kind) => (
          <Button
            key={kind}
            size="sm"
            variant={view === kind ? 'secondary' : 'ghost'}
            aria-pressed={view === kind}
            onClick={() => setView(kind)}
          >
            {labels[kind]}
          </Button>
        ))}
      </nav>
      {view === 'graph' && graph && (
        <>
          <PipelineCanvasDiagram
            nodes={graph.nodes}
            entry={graph.entry}
            run={{ stageStates, traversedEdges, state: receipt.state, stageId: read?.run.stageId }}
          />
          {read?.commands.map(({ stageId, branchKey, receipt }) => (
            <div
              key={receipt.identity.invocation.invocationId}
              className="space-y-1 rounded-md border p-3"
            >
              <h4 className="break-all text-sm font-medium">
                {branchKey ? `${stageId} · ${branchKey}` : stageId}
              </h4>
              <CommandRunResult receipt={receipt} />
            </div>
          ))}
        </>
      )}
      {view === 'timeline' && (
        <ol className="space-y-2" aria-label={labels.timeline}>
          {read?.visits.map((visit) => (
            <li
              key={visit.id}
              className="space-y-1 rounded-md border bg-card p-3 text-card-foreground"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="break-all font-mono text-sm font-medium">{visit.stageId}</p>
                <PipelineStatusBadge state={visit.state} />
              </div>
              <p className="text-xs text-muted-foreground">
                {t('pipelines.stageAttempt', 'Attempt {{attempt}}', { attempt: visit.attempt + 1 })}
              </p>
              {(visit.blockReason || visit.resultPreview) && (
                <p className="whitespace-pre-wrap break-words text-sm">
                  {visit.blockReason || visit.resultPreview?.summary}
                </p>
              )}
              {read.commands
                .filter(({ receipt }) => receipt.identity.invocation.visitId === visit.id)
                .map(({ receipt }) => (
                  <CommandRunResult
                    key={receipt.identity.invocation.invocationId}
                    receipt={receipt}
                  />
                ))}
            </li>
          ))}
          {!read?.visits.length && (
            <li className="text-sm text-muted-foreground">
              {t('pipelines.canvas.noRunVisits', 'No stage visits are available yet.')}
            </li>
          )}
        </ol>
      )}
      {view === 'json' && (
        <pre
          aria-label={labels.json}
          tabIndex={0}
          className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 scrollbar-sleek whitespace-pre-wrap break-all text-xs"
        >
          {JSON.stringify(
            read
              ? {
                  receipt,
                  visits: read.visits,
                  ...(read.commands.length > 0 && { commands: read.commands })
                }
              : { receipt },
            null,
            2
          )}
        </pre>
      )}
    </div>
  )
}

function CommandRunResult({ receipt }: { receipt: z.infer<typeof PublicOperationReceipt> }) {
  const t = useTranslate()
  const { execution, acceptance } = receipt
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {execution?.exitCode != null && (
        <p>
          {t('pipelines.command.observedExit', 'Process exit code {{code}}', {
            code: execution.exitCode
          })}
        </p>
      )}
      {receipt.reason && <p className="break-words">{receipt.reason}</p>}
      {acceptance && (
        <pre className="max-h-60 overflow-auto scrollbar-sleek whitespace-pre-wrap break-all font-mono text-xs">
          {JSON.stringify(acceptance.output, null, 2)}
        </pre>
      )}
    </div>
  )
}
