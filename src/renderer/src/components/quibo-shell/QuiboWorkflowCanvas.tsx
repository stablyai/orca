import type React from 'react'
import { useId, useRef, useState } from 'react'
import { Bot, GitPullRequest, Maximize, Minus, Plus, User } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  quiboWorkflowGraph,
  type QuiboWorkflow,
  type QuiboWorkflowStep
} from './quibo-workflow-graph'

const MIN_ZOOM = 0.4
const MAX_ZOOM = 1.6
const CANVAS_PADDING = 24

function stepKind(step: QuiboWorkflowStep, t: Translate): { icon: typeof Bot; label: string } {
  if (step.kind === 'person') {
    return { icon: User, label: t('quibo.shell.workflows.person', 'Person') }
  }
  if (step.kind === 'check') {
    return { icon: GitPullRequest, label: t('quibo.shell.workflows.check', 'CI and reviews') }
  }
  return { icon: Bot, label: t('quibo.shell.workflows.agent', 'Agent') }
}

function stepNotes(step: QuiboWorkflowStep, t: Translate): string[] {
  const passes =
    step.passesOn === 'merge'
      ? t('quibo.shell.workflows.passesOnMerge', 'Passes when merged')
      : step.needsApproval
        ? t('quibo.shell.workflows.needsApproval', 'Waits for approval')
        : step.verdict
          ? t('quibo.shell.workflows.verdict', 'Ends with pass or fail')
          : null
  const back = !step.returnsTo
    ? null
    : step.kind === 'person'
      ? t('quibo.shell.workflows.rejected', 'If rejected: {{step}}', {
          step: step.returnsTo
        })
      : t('quibo.shell.workflows.failed', 'If it fails: {{step}}', { step: step.returnsTo })
  return [passes, back].filter((note) => note !== null)
}

function WorkflowLane({ workflow }: { workflow: QuiboWorkflow }): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const graph = quiboWorkflowGraph(workflow.steps)
  return (
    <section aria-labelledby={`${id}-name`} data-testid="quibo-workflow">
      <h2 id={`${id}-name`} className="mb-3 flex items-center gap-2 text-sm font-medium">
        {workflow.name}
        {workflow.disabled ? (
          <Badge variant="outline">{t('quibo.shell.orgPages.workflowOff', 'Off')}</Badge>
        ) : null}
      </h2>
      <div className="relative" style={{ width: graph.width, height: graph.height }}>
        <svg
          aria-hidden
          width={graph.width}
          height={graph.height}
          className="absolute inset-0 overflow-visible text-muted-foreground"
          fill="none"
          stroke="currentColor"
        >
          <defs>
            <marker
              id={`${id}-arrow`}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M1 1 7 4 1 7" fill="none" stroke="currentColor" />
            </marker>
          </defs>
          {graph.forward.map(({ key, path }) => (
            <path key={key} d={path} markerEnd={`url(#${id}-arrow)`} />
          ))}
          {graph.returns.map(({ key, path }) => (
            <path key={key} d={path} strokeDasharray="4 4" markerEnd={`url(#${id}-arrow)`} />
          ))}
        </svg>
        <ol>
          {graph.nodes.map(({ step, key, x }) => {
            const { icon: Icon, label } = stepKind(step, t)
            return (
              <li
                key={key}
                className="absolute top-0 flex flex-col gap-1 overflow-hidden rounded-lg border border-border bg-card p-3 text-card-foreground"
                style={{ left: x, width: NODE_WIDTH, height: NODE_HEIGHT }}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate" title={step.name}>
                    {step.name}
                  </span>
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {step.role ? `${label} · ${step.role}` : label}
                </span>
                {stepNotes(step, t).map((note) => (
                  <span key={note} className="truncate text-xs" title={note}>
                    {note}
                  </span>
                ))}
              </li>
            )
          })}
        </ol>
      </div>
    </section>
  )
}

/** Every workflow of the organisation on one canvas, to look at and not to change. */
export function QuiboWorkflowCanvas({
  workflows
}: {
  workflows: readonly QuiboWorkflow[]
}): React.JSX.Element {
  const t = useTranslate()
  const [zoom, setZoom] = useState(1)
  const canvasRef = useRef<HTMLDivElement>(null)
  const zoomTo = (next: number): void =>
    setZoom(Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)) * 10) / 10)
  const fit = (): void => {
    const width = Math.max(...workflows.map(({ steps }) => quiboWorkflowGraph(steps).width), 1)
    const room = (canvasRef.current?.clientWidth ?? 0) - 2 * CANVAS_PADDING
    // Rounded down, so the last step never stays cut off.
    zoomTo(Math.min(1, Math.floor((room / width) * 10) / 10))
    canvasRef.current?.scrollTo({ left: 0, top: 0 })
  }
  if (workflows.length === 0) {
    return (
      <p role="status" className="p-5 text-xs text-muted-foreground">
        {t('quibo.shell.orgPages.noWorkflows', 'The engine has no workflows.')}
      </p>
    )
  }
  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={canvasRef}
        role="region"
        aria-label={t('quibo.shell.workflows.canvas', 'Workflow graph')}
        tabIndex={0}
        className="absolute inset-0 overflow-auto bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[20px_20px] outline-none scrollbar-sleek focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <div className="flex w-max flex-col gap-10" style={{ zoom, padding: CANVAS_PADDING }}>
          {workflows.map((workflow) => (
            <WorkflowLane key={workflow.name} workflow={workflow} />
          ))}
        </div>
      </div>
      <div className="absolute right-4 bottom-4 flex items-center rounded-md border border-border bg-card p-0.5">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('quibo.shell.workflows.zoomOut', 'Zoom out')}
          disabled={zoom <= MIN_ZOOM}
          onClick={() => zoomTo(zoom - 0.1)}
        >
          <Minus />
        </Button>
        <span className="w-10 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('quibo.shell.workflows.zoomIn', 'Zoom in')}
          disabled={zoom >= MAX_ZOOM}
          onClick={() => zoomTo(zoom + 0.1)}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('quibo.shell.workflows.fit', 'Fit to width')}
          onClick={fit}
        >
          <Maximize />
        </Button>
      </div>
    </div>
  )
}
