import React from 'react'

export function ChecksPanelEmptyNotice({
  title,
  description,
  children
}: {
  title: string
  description: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="px-4 py-6">
      <div className="text-sm font-medium text-foreground">{title}</div>
      <div className="mt-1 text-xs text-muted-foreground">{description}</div>
      {children}
    </div>
  )
}
