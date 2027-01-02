import React from 'react'
import type { LineageRail, LineageRowGuides } from '../listing/lineage-row-projection'

// Why: the card's title row center; single-line cards override it in CSS via :has().
const TITLE_CENTER = 'var(--worktree-lineage-title-center, 16px)'
// Why: starts the stem just under the parent's status-lane icon instead of crossing it.
const STEM_TOP_BELOW_TITLE = '12px'

function railXs(rail: LineageRail | null): number[] {
  const xs: number[] = []
  for (let node = rail; node; node = node.next) {
    xs.push(node.x)
  }
  return xs
}

/** Tree connectors for one row; virtual rows paint only their own slice. */
export function LineageGuides({
  guides,
  before,
  height,
  hidden,
  rowLeft = 0
}: {
  guides: LineageRowGuides
  before: number
  height?: number
  hidden: boolean
  rowLeft?: number
}): React.JSX.Element | null {
  if (hidden) {
    return null
  }

  const titleCenter = `calc(${before}px + ${TITLE_CENTER})`
  const { branch } = guides
  return (
    <div
      aria-hidden="true"
      data-worktree-lineage-guides=""
      className={
        height !== undefined
          ? 'pointer-events-none absolute inset-x-0 top-0 overflow-hidden'
          : 'pointer-events-none absolute inset-0'
      }
      style={height !== undefined ? { height } : undefined}
    >
      {railXs(guides.rails).map((x) => (
        <span
          key={x}
          data-worktree-lineage-guide="rail"
          className="absolute top-0 bottom-0 w-px"
          style={{ left: x - rowLeft }}
        />
      ))}
      {branch && !branch.last && (
        <>
          <span
            data-worktree-lineage-guide="rail"
            className="absolute top-0 bottom-0 w-px"
            style={{ left: branch.x - rowLeft }}
          />
          {/* Why: a tee, not an elbow, so translucent strokes never overlap and double up. */}
          <span
            data-worktree-lineage-guide="rail"
            className="absolute h-px"
            style={{
              left: branch.x - rowLeft + 1,
              width: branch.to - branch.x - 1,
              top: titleCenter
            }}
          />
        </>
      )}
      {branch?.last && (
        <span
          data-worktree-lineage-guide="branch"
          className="absolute top-0 rounded-bl-[6px] border-b border-l"
          style={{
            left: branch.x - rowLeft,
            width: branch.to - branch.x,
            height: `calc(${titleCenter} + 1px)`
          }}
        />
      )}
      {guides.stem !== null && (
        <span
          data-worktree-lineage-guide="stem"
          className="absolute bottom-0 w-px"
          style={{
            left: guides.stem - rowLeft,
            top: `calc(${titleCenter} + ${STEM_TOP_BELOW_TITLE})`
          }}
        />
      )}
    </div>
  )
}

/** Project-to-child tree connector drawn in the left gutter under the project badge. */
export function ProjectTreeGuide({
  x,
  to,
  last,
  drawBranch,
  before,
  height,
  hidden
}: {
  x: number
  to: number
  last: boolean
  drawBranch: boolean
  before: number
  height?: number
  hidden: boolean
}): React.JSX.Element | null {
  if (hidden) {
    return null
  }

  const titleCenter = `calc(${before}px + ${TITLE_CENTER})`
  return (
    <div
      aria-hidden="true"
      data-worktree-lineage-guides=""
      className={
        height !== undefined
          ? 'pointer-events-none absolute inset-x-0 top-0 overflow-hidden'
          : 'pointer-events-none absolute inset-0'
      }
      style={height !== undefined ? { height } : undefined}
    >
      {!last && (
        <span
          data-worktree-lineage-guide="rail"
          className="absolute top-0 bottom-0 w-px"
          style={{ left: x }}
        />
      )}
      {drawBranch && (
        <span
          data-worktree-lineage-guide="branch"
          className="absolute rounded-bl-[6px] border-b border-l"
          style={{
            left: x,
            width: Math.max(0, to - x),
            top: last ? 0 : `calc(${titleCenter} - 6px)`,
            height: last ? `calc(${titleCenter} + 1px)` : '7px'
          }}
        />
      )}
    </div>
  )
}
