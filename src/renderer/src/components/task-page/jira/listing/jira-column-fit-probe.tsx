import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import type { JiraListColumnId } from './jira-list-columns'

const NATURAL_TRACKS = 'repeat(3, max-content) 104px'
const PROBE_STYLE: CSSProperties & Record<`--jira-${string}`, string> = {
  '--jira-cols-md': NATURAL_TRACKS,
  '--jira-cols-lg': NATURAL_TRACKS,
  '--jira-cols-xl': NATURAL_TRACKS
}

/** Measures a column's widest cell before paint, from issue rows that include the collapsed groups. */
export function JiraColumnFitProbe({
  children,
  column,
  onMeasure
}: {
  /** Issue rows showing Key, Issue and, for any other column, that column third. */
  children: ReactNode
  column: JiraListColumnId
  onMeasure: (width: number) => void
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const cellIndex = column === 'key' ? 0 : column === 'title' ? 1 : 2
    const cells = [...(ref.current?.children ?? [])].map((row) => row.children[cellIndex])
    onMeasure(Math.max(0, ...cells.map((cell) => cell?.getBoundingClientRect().width ?? 0)))
  }, [column, onMeasure])
  return (
    <div ref={ref} inert className="invisible absolute size-0 overflow-hidden" style={PROBE_STYLE}>
      {children}
    </div>
  )
}
