import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { PipelineWorkspace } from './use-pipeline-workspace'
import type { usePipelineRun } from './use-pipeline-run'
import { PipelineCanvasDiagram } from './PipelineCanvasDiagram'
import { PipelineTimeline } from './PipelineTimeline'
import { PipelineRunRoute } from './PipelineRunRoute'
import { projectLegacyPipelineGraph } from './legacy-pipeline-canvas-graph'

type RunView = 'graph' | 'timeline' | 'json'

export function PipelineRunHistory({
  model,
  workspace
}: {
  model: ReturnType<typeof usePipelineRun>
  workspace: PipelineWorkspace
}) {
  const t = useTranslate()
  const { read } = model
  const definition = read?.definition
  const [view, setView] = useState<RunView>('timeline')
  const graph = useMemo(() => definition && projectLegacyPipelineGraph(definition), [definition])
  if (!read) {
    return null
  }
  const run = read.status.run
  const stageStates = new Map(
    read.visits.map((visit) => [
      visit.stageId,
      visit.resultPreview?.checkResult === 'failed' ? 'failed' : visit.state
    ])
  )
  const traversedEdges = new Set<string>()
  if (graph) {
    for (const [index, visit] of read.visits.entries()) {
      const rework = visit.decision?.action === 'rework'
      const target = rework ? visit.decision?.target : visit.outcome?.target
      const next = read.visits[index + 1]
      if (
        !target ||
        (target.kind === 'stage'
          ? next?.stageId !== target.stageId
          : next !== undefined || run.state !== 'completed')
      ) {
        continue
      }
      const node = graph.nodes.find(({ id }) => id === visit.stageId)
      const arc = node?.arcs.find((candidate) =>
        rework
          ? candidate.kind === 'owner'
          : candidate.edge !== undefined && candidate.id === visit.outcome?.id
      )
      if (arc) {
        traversedEdges.add(arc.key)
      }
    }
  }
  const labels: Record<RunView, string> = {
    graph: t('pipelines.canvas.runGraph', 'Graph'),
    timeline: t('pipelines.canvas.runTimeline', 'Timeline'),
    json: t('pipelines.canvas.runJson', 'Run JSON')
  }
  return (
    <section className="space-y-4" aria-label={t('pipelines.actualHistory', 'Execution history')}>
      <nav
        aria-label={t('pipelines.canvas.runViews', 'Run views')}
        className="flex flex-wrap gap-1 border-b pb-2"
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
        <PipelineCanvasDiagram
          nodes={graph.nodes}
          entry={graph.entry}
          run={{ stageStates, traversedEdges, state: run.state, stageId: run.stageId }}
        />
      )}
      {view === 'timeline' && (
        <>
          <PipelineRunRoute read={read} />
          <PipelineTimeline model={model} workspace={workspace} />
        </>
      )}
      {view === 'json' && (
        <pre
          aria-label={labels.json}
          tabIndex={0}
          className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 scrollbar-sleek whitespace-pre-wrap break-all text-xs"
        >
          {JSON.stringify(
            { status: read.status, visits: read.visits, events: read.events },
            null,
            2
          )}
        </pre>
      )}
    </section>
  )
}
