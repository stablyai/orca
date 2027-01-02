import React from 'react'
import { fileExplorerIndent } from '../tree/file-explorer-indent'

const CHEVRON_HALF_WIDTH_PX = 6

export function FileExplorerIndentGuides({ depth }: { depth: number }): React.JSX.Element | null {
  if (depth <= 0) {
    return null
  }
  return (
    <>
      {Array.from({ length: depth }, (_, level) => (
        <span
          key={level}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 z-10 w-px bg-muted-foreground/15"
          style={{ left: `calc(${fileExplorerIndent(level)} + ${CHEVRON_HALF_WIDTH_PX}px)` }}
        />
      ))}
    </>
  )
}
