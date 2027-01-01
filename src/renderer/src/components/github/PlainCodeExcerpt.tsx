import React from 'react'
import { cn } from '@/lib/class-names'

/** Unhighlighted stand-in shown while MonacoCodeExcerpt loads. */
export function PlainCodeExcerpt({
  lines,
  firstLineNumber,
  highlightedStartLine,
  highlightedEndLine
}: {
  lines: readonly string[]
  firstLineNumber: number
  highlightedStartLine: number
  highlightedEndLine: number
}): React.JSX.Element {
  return (
    <pre className="code-editor-colors overflow-x-auto py-1 text-[12px] leading-5">
      {lines.map((codeLine, index) => {
        const lineNumber = firstLineNumber + index
        const isCommentedLine =
          lineNumber >= highlightedStartLine && lineNumber <= highlightedEndLine
        return (
          <div
            key={lineNumber}
            className={cn('flex font-mono', isCommentedLine && 'bg-emerald-500/10')}
          >
            <span className="w-12 shrink-0 select-none border-r border-border/40 px-2 text-right text-muted-foreground">
              {lineNumber}
            </span>
            <code className="min-w-0 flex-1 px-3 text-foreground">{codeLine || ' '}</code>
          </div>
        )
      })}
    </pre>
  )
}
