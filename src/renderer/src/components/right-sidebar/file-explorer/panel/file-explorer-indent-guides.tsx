import React from 'react'

export const FILE_EXPLORER_INDENT_PX = 16
export const FILE_EXPLORER_ROW_INSET_PX = 8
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
          className="pointer-events-none absolute inset-y-0 w-px bg-muted-foreground/15"
          style={{
            left: `${level * FILE_EXPLORER_INDENT_PX + FILE_EXPLORER_ROW_INSET_PX + CHEVRON_HALF_WIDTH_PX}px`
          }}
        />
      ))}
    </>
  )
}
