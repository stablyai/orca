import React from 'react'
import { AppWindow } from 'lucide-react'

export function WorkspaceWindowMarkerBadge({ label }: { label: string }): React.JSX.Element {
  return (
    <span
      data-worktree-window-marker-badge=""
      className="inline-flex shrink-0 items-center gap-1 rounded border border-worktree-sidebar-border/80 bg-worktree-sidebar-accent/40 px-1.5 py-px text-3xs font-medium leading-tight text-muted-foreground"
    >
      <AppWindow className="size-2.5 shrink-0 opacity-80" aria-hidden="true" />
      <span>{label}</span>
    </span>
  )
}
