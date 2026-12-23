import type { CSSProperties } from 'react'
import type { BotSidebarTreeBranch } from './bot-sidebar-tree-branches'

function railStyle(level: number): CSSProperties {
  return {
    insetInlineStart: `calc(${level} * var(--bot-tree-indent) - var(--bot-tree-elbow-width))`
  }
}

export function BotSidebarTreeRails({ branch }: { branch: BotSidebarTreeBranch }) {
  const { depth, rails, continues, active, activeBelow } = branch
  const branchStyle = railStyle(depth)
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0">
      {rails.map((rail) => (
        <span
          key={rail.level}
          className="absolute inset-y-0 border-s"
          data-bot-tree-rail="ancestor"
          data-bot-tree-active-rail={rail.active || undefined}
          style={railStyle(rail.level)}
        />
      ))}
      {continues && (
        <span
          className="absolute bottom-0 border-s"
          data-bot-tree-rail="tail"
          data-bot-tree-active-rail={activeBelow || undefined}
          style={branchStyle}
        />
      )}
      <span
        className="absolute top-0 rounded-es-md border-s border-b"
        data-bot-tree-rail="elbow"
        data-bot-tree-active-rail={active || undefined}
        data-bot-tree-active-stem={activeBelow || undefined}
        style={branchStyle}
      />
    </span>
  )
}
