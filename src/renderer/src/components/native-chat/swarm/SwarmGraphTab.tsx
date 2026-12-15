import { useMemo } from 'react'
import { ArrowRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SwarmGraphEdge,
  SwarmMemberStatus,
  SwarmSnapshot
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import { computeSwarmGraphLayout } from './swarm-board-model'

type SwarmGraphTabProps = {
  snapshot: SwarmSnapshot
  onFilterByMember: (memberName: string) => void
}

const SVG_WIDTH = 540
const SVG_HEIGHT = 276
const NODE_HEIGHT = 28

function nodePillWidth(name: string): number {
  return Math.min(132, Math.max(80, name.length * 7.2 + 22))
}

function edgeRayDistance(dx: number, dy: number, halfW: number, halfH: number): number {
  const dist = Math.hypot(dx, dy) || 1
  const ux = Math.abs(dx) / dist
  const uy = Math.abs(dy) / dist
  const tx = ux > 0.001 ? halfW / ux : Number.POSITIVE_INFINITY
  const ty = uy > 0.001 ? halfH / uy : Number.POSITIVE_INFINITY
  return Math.min(tx, ty)
}

function nodeStatusStroke(status: SwarmMemberStatus): string {
  if (status === 'working') {
    return 'var(--agent-working)'
  }
  if (status === 'waiting') {
    return 'var(--status-success)'
  }
  if (status === 'killed') {
    return 'var(--destructive)'
  }
  return 'var(--border)'
}

export function SwarmGraphTab({
  snapshot,
  onFilterByMember
}: SwarmGraphTabProps): React.JSX.Element {
  const t = useTranslate()

  const { nodes, filteredEdges } = useMemo(
    () => computeSwarmGraphLayout(snapshot.members, snapshot.edges, SVG_WIDTH, SVG_HEIGHT),
    [snapshot.edges, snapshot.members]
  )

  const nodeByName = useMemo(() => {
    const map = new Map(nodes.map((node) => [node.name, node]))
    return map
  }, [nodes])

  const sortedEdges = useMemo<SwarmGraphEdge[]>(
    () => [...filteredEdges].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from)),
    [filteredEdges]
  )

  const maxCount = useMemo(
    () => sortedEdges.reduce((max, edge) => Math.max(max, edge.count), 1),
    [sortedEdges]
  )

  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
      <section className="space-y-2 rounded-lg border border-border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {t('components.native-chat.swarm.graph.heading', 'Mention flow')}
          </h3>
          <span className="text-2xs text-muted-foreground tabular-nums">
            {t(
              'components.native-chat.swarm.graph.subtitle',
              '{{nodes}} agents · {{edges}} links',
              {
                nodes: nodes.length,
                edges: sortedEdges.length
              }
            )}
          </span>
        </div>

        {nodes.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            {t('components.native-chat.swarm.graph.empty', 'No worker interactions recorded yet.')}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-border/60 bg-background p-2">
            <svg
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              className="mx-auto block h-auto w-full max-w-xl"
              role="img"
              aria-label={t(
                'components.native-chat.swarm.graph.ariaLabel',
                'Swarm mention interaction graph'
              )}
            >
              <defs>
                <marker
                  id="swarm-graph-arrow"
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--muted-foreground)" />
                </marker>
              </defs>

              {sortedEdges.map((edge) => {
                const from = nodeByName.get(edge.from)
                const to = nodeByName.get(edge.to)
                if (!from || !to) {
                  return null
                }
                const dx = to.x - from.x
                const dy = to.y - from.y
                const dist = Math.hypot(dx, dy) || 1
                const padStart = edgeRayDistance(
                  dx,
                  dy,
                  nodePillWidth(from.name) / 2 + 4,
                  NODE_HEIGHT / 2 + 4
                )
                const padEnd = edgeRayDistance(
                  dx,
                  dy,
                  nodePillWidth(to.name) / 2 + 6,
                  NODE_HEIGHT / 2 + 6
                )
                const x1 = from.x + (dx / dist) * padStart
                const y1 = from.y + (dy / dist) * padStart
                const x2 = to.x - (dx / dist) * padEnd
                const y2 = to.y - (dy / dist) * padEnd
                const curve = 22
                const mx = (x1 + x2) / 2 - (dy / dist) * curve
                const my = (y1 + y2) / 2 + (dx / dist) * curve
                // Place label slightly off-midpoint along the quadratic arc with a card pill so nearby counts never collide.
                const tPos = 0.44
                const invT = 1 - tPos
                const lx = invT * invT * x1 + 2 * invT * tPos * mx + tPos * tPos * x2
                const ly = invT * invT * y1 + 2 * invT * tPos * my + tPos * tPos * y2
                const strokeWidth = 1.25 + (edge.count / maxCount) * 2.25

                return (
                  <g key={`${edge.from}->${edge.to}`}>
                    <path
                      d={`M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`}
                      fill="none"
                      stroke="var(--muted-foreground)"
                      strokeOpacity="0.65"
                      strokeWidth={strokeWidth}
                      markerEnd="url(#swarm-graph-arrow)"
                    />
                    <rect
                      x={lx - 9}
                      y={ly - 8}
                      width={18}
                      height={16}
                      rx={8}
                      fill="var(--card)"
                      stroke="var(--border)"
                      strokeWidth="1"
                    />
                    <text
                      x={lx}
                      y={ly}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize="10"
                      fontWeight="500"
                      fill="var(--foreground)"
                    >
                      {edge.count}
                    </text>
                  </g>
                )
              })}

              {nodes.map((node) => {
                const width = nodePillWidth(node.name)
                const height = NODE_HEIGHT
                return (
                  <g
                    key={node.name}
                    role="button"
                    tabIndex={0}
                    className="cursor-pointer outline-none"
                    aria-label={t(
                      'components.native-chat.swarm.graph.filterNode',
                      'Filter board posts for {{name}}',
                      { name: node.name }
                    )}
                    onClick={() => onFilterByMember(node.name)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        onFilterByMember(node.name)
                      }
                    }}
                  >
                    <rect
                      x={node.x - width / 2}
                      y={node.y - height / 2}
                      width={width}
                      height={height}
                      rx={14}
                      fill="var(--card)"
                      stroke={nodeStatusStroke(node.status)}
                      strokeWidth={node.isCoordinator ? 2 : 1.5}
                    />
                    <text
                      x={node.x}
                      y={node.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize="11"
                      fontWeight={node.isCoordinator ? '600' : '500'}
                      fill="var(--foreground)"
                    >
                      {node.name}
                    </text>
                  </g>
                )
              })}
            </svg>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
          {t('components.native-chat.swarm.graph.edgesHeading', 'Interaction breakdown')}
        </h3>
        {sortedEdges.length === 0 ? (
          <p className="rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground">
            {t(
              'components.native-chat.swarm.graph.noEdges',
              'No direct @mentions or @all broadcasts between workers yet.'
            )}
          </p>
        ) : (
          <div className="space-y-1.5">
            {sortedEdges.map((edge) => (
              <div
                key={`${edge.from}->${edge.to}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs-compact"
                    onClick={() => onFilterByMember(edge.from)}
                  >
                    @{edge.from}
                  </Button>
                  <ArrowRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs-compact"
                    onClick={() => onFilterByMember(edge.to)}
                  >
                    @{edge.to}
                  </Button>
                </div>

                <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                  <Badge variant="compactOutline">
                    {t('components.native-chat.swarm.graph.totalPosts', '{{count}} total', {
                      count: edge.count
                    })}
                  </Badge>
                  {edge.direct > 0 ? (
                    <Badge variant="compactMuted">
                      {t('components.native-chat.swarm.graph.directCount', '{{count}} direct', {
                        count: edge.direct
                      })}
                    </Badge>
                  ) : null}
                  {edge.viaAll > 0 ? (
                    <Badge variant="compactSubtle">
                      {t('components.native-chat.swarm.graph.viaAllCount', '{{count}} @all', {
                        count: edge.viaAll
                      })}
                    </Badge>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
