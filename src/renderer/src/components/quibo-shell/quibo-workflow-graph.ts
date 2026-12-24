import type { QuiboOrgDirectory } from '../../../../shared/quibo/control-room-types'

type ReadyDirectory = Extract<QuiboOrgDirectory, { status: 'ready' }>
export type QuiboWorkflow = NonNullable<ReadyDirectory['workflows']>[number]
export type QuiboWorkflowStep = QuiboWorkflow['steps'][number]

export const NODE_WIDTH = 200
export const NODE_HEIGHT = 104
const GAP = 48
const ARC_STEP = 20

export type QuiboWorkflowGraph = {
  width: number
  height: number
  nodes: { step: QuiboWorkflowStep; key: string; x: number }[]
  /** SVG paths, each ending in an arrow. */
  forward: { key: string; path: string }[]
  returns: { key: string; path: string }[]
}

/** The steps in a row, with the way back of each step below them. */
export function quiboWorkflowGraph(steps: readonly QuiboWorkflowStep[]): QuiboWorkflowGraph {
  const x = (index: number): number => index * (NODE_WIDTH + GAP)
  const middle = NODE_HEIGHT / 2
  const back = steps
    .map((step, from) => ({ from, to: steps.findIndex(({ name }) => name === step.returnsTo) }))
    .filter(({ from, to }) => to !== -1 && to < from)
    // Shorter ways back run closer to the steps, so none crosses a longer one's line.
    .sort((a, b) => a.from - a.to - (b.from - b.to))
  return {
    width: steps.length === 0 ? 0 : x(steps.length - 1) + NODE_WIDTH,
    height: NODE_HEIGHT + (back.length > 0 ? (back.length + 1) * ARC_STEP : 0),
    nodes: steps.map((step, index) => ({ step, key: `${index}:${step.name}`, x: x(index) })),
    forward: steps.slice(1).map((step, index) => ({
      key: `${index}:${step.name}`,
      path: `M ${x(index) + NODE_WIDTH} ${middle} H ${x(index + 1) - 2}`
    })),
    returns: back.map(({ from, to }, order) => {
      const low = NODE_HEIGHT + (order + 1) * ARC_STEP
      const start = x(from) + NODE_WIDTH / 2 - 12
      // The longest way back into a step ends furthest left, outside the shorter ones.
      const inside = back.slice(0, order).filter((other) => other.to === to).length
      const end = x(to) + NODE_WIDTH / 2 + 12 - inside * 12
      return {
        key: `${from}:${to}`,
        path: `M ${start} ${NODE_HEIGHT} V ${low - 8} q 0 8 -8 8 H ${end + 8} q -8 0 -8 -8 V ${NODE_HEIGHT + 2}`
      }
    })
  }
}
