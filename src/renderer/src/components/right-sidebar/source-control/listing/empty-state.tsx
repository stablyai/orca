import React from 'react'

export function EmptyState({
  heading,
  supportingText
}: {
  heading: string
  supportingText: string
}): React.JSX.Element {
  return (
    <div className="px-4 py-6">
      <div className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{heading}</div>
      <div className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {supportingText}
      </div>
    </div>
  )
}
