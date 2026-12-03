import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { PipelineCanvasConnectionConfirmation } from './PipelineCanvasConnectionConfirmation'
import { PipelineCanvasDiagram } from './PipelineCanvasDiagram'
import {
  canvasChain,
  canUseCanvasPort,
  proposeCanvasConnection,
  reorderCanvasChain,
  type CanvasConnectionEdit,
  type CanvasConnectionIssue
} from './pipeline-canvas-edits'
import {
  canvasHeight,
  canvasPreferencesKey,
  canvasZoom,
  readCanvasPreferences,
  saveCanvasPreferences
} from './pipeline-canvas-preferences'
import { canvasStageLabel } from './pipeline-canvas-labels'
import type { CanvasDocument } from './workflow-canvas-document'
import type { CanvasNode, CanvasSelection } from './workflow-canvas-graph'

type Confirmation = {
  canvas: CanvasDocument
  source: CanvasNode
  target: CanvasNode
  current?: string
  redirectMessage?: string
  edits: readonly CanvasConnectionEdit[]
  restoreFocus: () => void
}

export function PipelineCanvasRouteEditor({
  canvas,
  nodes,
  entry,
  selection,
  invalid,
  diagnosticSelection,
  mode,
  disabled,
  emptyLabel,
  missingIdLabel,
  onSelect,
  onChange
}: {
  canvas: CanvasDocument
  nodes: readonly CanvasNode[]
  entry?: number
  selection?: CanvasSelection
  invalid: readonly CanvasSelection[]
  diagnosticSelection?: CanvasSelection
  mode: 'canvas' | 'form'
  disabled?: boolean
  emptyLabel: string
  missingIdLabel: string
  onSelect: (selection: CanvasSelection) => void
  onChange: (text: string) => void
}) {
  const t = useTranslate()
  const preferencesKey = canvasPreferencesKey(canvas)
  const [preferences, setPreferences] = useState(() => readCanvasPreferences(preferencesKey))
  const [message, setMessage] = useState<string>()
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const pending =
    mode === 'canvas' && !disabled && confirmation?.canvas === canvas ? confirmation : undefined
  if (confirmation && !pending) {
    setConfirmation(undefined)
  }
  const chain = useMemo(() => canvasChain(nodes, entry), [nodes, entry])
  const ports = useMemo(
    () => new Set(nodes.filter((node) => canUseCanvasPort(nodes, node)).map(({ index }) => index)),
    [nodes]
  )
  const byKey = new Map(nodes.map((node) => [node.key, node]))
  const ordered = chain ?? [
    ...preferences.rows.flatMap((key) => byKey.get(key) ?? []),
    ...nodes.filter(({ key }) => !preferences.rows.includes(key))
  ]

  function persist(next: typeof preferences) {
    setPreferences(next)
    setMessage(
      saveCanvasPreferences(preferencesKey, next)
        ? undefined
        : t('pipelines.canvas.layoutSaveFailed', 'Could not save the layout in this profile.')
    )
  }

  function moveRow(index: number, offset: number) {
    const next = ordered.slice()
    const [moved] = next.splice(index, 1)
    next.splice(index + offset, 0, moved)
    if (chain) {
      const text = reorderCanvasChain(canvas, next)
      if (!text) {
        setMessage(
          t(
            'pipelines.canvas.bindingOrder',
            'This order would leave a binding without an earlier source stage.'
          )
        )
        return
      }
      setMessage(undefined)
      onChange(text)
    } else {
      persist({ ...preferences, rows: next.map(({ key }) => key) })
    }
    onSelect({ node: moved.index })
  }

  function connectionMessage(issue: CanvasConnectionIssue) {
    switch (issue) {
      case 'self':
        return t('pipelines.canvas.connectionSelf', 'Choose a different stage.')
      case 'stage':
        return t(
          'pipelines.canvas.connectionStage',
          'Choose stages with valid, unique IDs and editable ports. Parallel children connect through their group.'
        )
      case 'graph':
        return t(
          'pipelines.canvas.connectionGraph',
          'This transition conflicts with the route order or creates an invalid cycle.'
        )
      case 'duplicate':
        return t('pipelines.canvas.connectionDuplicate', 'That transition already exists.')
      case 'bindings':
        return t(
          'pipelines.canvas.connectionBinding',
          'This transition would bypass a required binding source.'
        )
      case 'unreachable':
        return t('pipelines.canvas.connectionUnreachable', 'A stage would become unreachable.')
    }
  }

  function connect(source: number, target: number, restoreFocus: () => void) {
    const result = proposeCanvasConnection(canvas, nodes, nodes[source], nodes[target])
    if ('issue' in result) {
      setConfirmation(undefined)
      setMessage(connectionMessage(result.issue))
      return
    }
    const previous = result.current?.target
    const current =
      typeof previous === 'number'
        ? nodes[previous].title || nodes[previous].id
        : previous === 'completed'
          ? t('pipelines.canvas.completed', 'End · completed')
          : previous === 'failed'
            ? t('pipelines.canvas.failed', 'End · failed')
            : result.current?.targetLabel
    setMessage(undefined)
    setConfirmation({
      canvas,
      source: nodes[source],
      target: nodes[target],
      current,
      redirectMessage: result.redirectIssue && connectionMessage(result.redirectIssue),
      edits: result.edits,
      restoreFocus
    })
  }

  function closeConfirmation() {
    setConfirmation(undefined)
    pending?.restoreFocus()
  }

  if (!nodes.length) {
    return <p className="rounded-md border p-3 text-sm text-muted-foreground">{emptyLabel}</p>
  }

  return (
    <div
      className="min-w-0 space-y-2"
      onKeyDown={(event) => {
        if (pending && event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeConfirmation()
        }
      }}
    >
      <div hidden={mode !== 'canvas'} className="space-y-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-1">
            <Button
              size="xs"
              variant="outline"
              aria-label={t('pipelines.canvas.zoomOut', 'Zoom out')}
              disabled={disabled || preferences.zoom <= canvasZoom.min}
              onClick={() => persist({ ...preferences, zoom: preferences.zoom - canvasZoom.step })}
            >
              −
            </Button>
            <Button
              size="xs"
              variant="ghost"
              aria-label={t('pipelines.canvas.resetZoom', 'Reset zoom to 100%')}
              disabled={disabled}
              onClick={() => persist({ ...preferences, zoom: canvasZoom.initial })}
            >
              {preferences.zoom}%
            </Button>
            <Button
              size="xs"
              variant="outline"
              aria-label={t('pipelines.canvas.zoomIn', 'Zoom in')}
              disabled={disabled || preferences.zoom >= canvasZoom.max}
              onClick={() => persist({ ...preferences, zoom: preferences.zoom + canvasZoom.step })}
            >
              +
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {t('pipelines.canvas.graphHeight', 'Graph height')}
            </span>
            <Slider
              className="w-24"
              thumbLabels={[t('pipelines.canvas.graphHeight', 'Graph height')]}
              min={canvasHeight.min}
              max={canvasHeight.max}
              step={canvasHeight.step}
              value={[preferences.height]}
              disabled={disabled}
              onValueChange={([height]) => persist({ ...preferences, height })}
            />
          </div>
        </div>
        {pending && (
          <PipelineCanvasConnectionConfirmation
            source={pending.source.title || pending.source.id}
            target={pending.target.title || pending.target.id}
            current={pending.current}
            redirectMessage={pending.redirectMessage}
            edits={pending.edits}
            onApply={(edit) => {
              if (pending && pending.edits.includes(edit)) {
                closeConfirmation()
                onChange(edit.text)
                onSelect(edit.selection)
              }
            }}
            onCancel={closeConfirmation}
          />
        )}
        {mode === 'canvas' && message && (
          <p role="status" className="text-xs text-destructive">
            {message}
          </p>
        )}
        <PipelineCanvasDiagram
          nodes={nodes}
          entry={entry}
          selection={selection}
          invalid={invalid}
          diagnosticSelection={diagnosticSelection}
          onSelect={onSelect}
          positions={preferences.positions}
          completed={preferences.completed}
          height={preferences.height}
          zoom={preferences.zoom}
          interaction={
            disabled || mode !== 'canvas'
              ? undefined
              : {
                  ports,
                  confirming: Boolean(pending),
                  onMove({ target, point }) {
                    setConfirmation(undefined)
                    if ('terminal' in target) {
                      persist({ ...preferences, completed: point })
                      return
                    }
                    const positions = new Map(
                      [...preferences.positions].filter(([id]) => byKey.has(id))
                    )
                    positions.set(target.key, point)
                    persist({ ...preferences, positions })
                  },
                  onConnect: connect
                }
          }
        />
      </div>
      {mode === 'form' && (
        <div className="space-y-2 rounded-md border p-2">
          <p className="px-2 text-xs text-muted-foreground">
            {chain
              ? t('pipelines.canvas.executionOrder', 'Moving a row changes the execution order.')
              : t(
                  'pipelines.canvas.displayOrder',
                  'Moving a row changes the display order. Edit transitions to change execution.'
                )}
          </p>
          <ol className="space-y-1">
            {ordered.map((node, index) => (
              <li key={node.key} className="flex min-w-0 items-center gap-1">
                <Button
                  variant={selection?.node === node.index ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-pressed={selection?.node === node.index}
                  aria-invalid={
                    invalid.some(({ node: affected }) => affected === node.index) || undefined
                  }
                  className="min-w-0 flex-1 justify-between"
                  onClick={() => onSelect({ node: node.index })}
                >
                  <span className="min-w-0 truncate font-mono">{node.id || missingIdLabel}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {canvasStageLabel(node.kind, t, node.raw)}
                    {entry === node.index && ` · ${t('pipelines.workflow.entry', 'Entry')}`}
                  </span>
                </Button>
                {[
                  {
                    offset: -1,
                    Icon: ArrowUp,
                    label: t('pipelines.canvas.moveStageEarlier', 'Move {{id}} earlier', {
                      id: node.id
                    })
                  },
                  {
                    offset: 1,
                    Icon: ArrowDown,
                    label: t('pipelines.canvas.moveStageLater', 'Move {{id}} later', {
                      id: node.id
                    })
                  }
                ].map(({ offset, Icon, label }) => (
                  <Tooltip key={offset}>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={label}
                        disabled={
                          disabled || index + offset < 0 || index + offset >= ordered.length
                        }
                        onClick={() => moveRow(index, offset)}
                      >
                        <Icon />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent sideOffset={4}>{label}</TooltipContent>
                  </Tooltip>
                ))}
              </li>
            ))}
          </ol>
        </div>
      )}
      {mode === 'form' && message && (
        <p role="status" className="text-xs text-destructive">
          {message}
        </p>
      )}
    </div>
  )
}
