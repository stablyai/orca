import React from 'react'

export function AutomationQueueSectionHeading({
  id,
  title,
  caption,
  children
}: {
  id: string
  title: string
  caption: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex items-baseline gap-2">
      <h2 id={id} className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
      </h2>
      <span className="text-xs text-muted-foreground">{caption}</span>
      {children ? <div className="ml-auto">{children}</div> : null}
    </div>
  )
}
