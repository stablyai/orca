import { useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { layoutCanvasDiagram } from './pipeline-canvas-layout'
import type { CanvasSelection } from './workflow-canvas-graph'

export function PipelineCanvasWires({
  width,
  height,
  routes,
  preview,
  selection,
  invalid,
  traversedEdges,
  onSelect
}: {
  width: number
  height: number
  routes: ReturnType<typeof layoutCanvasDiagram>['routes']
  preview?: string
  selection?: CanvasSelection
  invalid?: readonly CanvasSelection[]
  traversedEdges?: ReadonlySet<string>
  onSelect?: (selection: CanvasSelection) => void
}) {
  const t = useTranslate()
  const arrow = useId()
  const invalidEdges = new Set(
    invalid?.filter(({ edge }) => edge !== undefined).map(({ node, edge }) => `${node}/${edge}`)
  )
  const paths = routes.map(({ arc, path }) => {
    const active =
      traversedEdges?.has(arc.key) ||
      (selection?.node === arc.node &&
        (selection.edge === undefined || selection.edge === arc.edge))
    return { arc, path, active, invalid: invalidEdges.has(`${arc.node}/${arc.edge}`) }
  })
  return (
    <svg
      width={width}
      height={height}
      className="pointer-events-none absolute inset-0 text-muted-foreground"
      aria-hidden={!onSelect || undefined}
    >
      <defs>
        <marker id={arrow} markerWidth="6" markerHeight="6" refX="6" refY="3" orient="auto">
          <path d="M 0 0 L 6 3 L 0 6 z" fill="context-stroke" />
        </marker>
      </defs>
      {paths
        .sort((a, b) => Number(Boolean(a.active)) - Number(Boolean(b.active)))
        .map(({ arc, path, active, invalid }) => {
          const select =
            arc.edge !== undefined && onSelect
              ? () => onSelect({ node: arc.node, edge: arc.edge, edgeId: arc.id })
              : undefined
          return (
            <g key={arc.key}>
              {active && (
                <path d={path} fill="none" strokeWidth={6} className="stroke-background" />
              )}
              <path
                d={path}
                stroke="currentColor"
                fill="none"
                strokeWidth={active ? 2 : 1}
                strokeDasharray={arc.kind === 'child' || arc.condition ? '4 3' : undefined}
                className={invalid ? 'text-destructive' : active ? 'text-foreground' : 'opacity-65'}
                markerEnd={`url(#${arrow})`}
              />
              {select && (
                <path
                  d={path}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={12}
                  role="button"
                  tabIndex={0}
                  aria-label={t(
                    'pipelines.canvas.selectRoute',
                    'Select transition {{id}} to {{target}}',
                    {
                      id: arc.id,
                      target: arc.targetLabel
                    }
                  )}
                  aria-pressed={selection?.node === arc.node && selection.edge === arc.edge}
                  pointerEvents="stroke"
                  className="cursor-pointer outline-none hover:stroke-ring/20 focus-visible:stroke-ring/40"
                  onClick={select}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      select()
                    }
                  }}
                />
              )}
            </g>
          )
        })}
      {preview && (
        <path
          aria-hidden="true"
          d={preview}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeDasharray="4 3"
          className="text-foreground"
          markerEnd={`url(#${arrow})`}
        />
      )}
    </svg>
  )
}
