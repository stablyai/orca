import type { ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'

type TerminalDaemonBannerFrameProps = {
  title: string
  body: string
  actions: ReactNode
  children?: ReactNode
}

export function TerminalDaemonBannerFrame({
  title,
  body,
  actions,
  children
}: TerminalDaemonBannerFrameProps): React.JSX.Element {
  return (
    <section
      role="alert"
      className="mx-2 mb-2 shrink-0 rounded-md border border-destructive/50 bg-worktree-sidebar-accent/40 p-2.5 text-worktree-sidebar-foreground"
    >
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-px size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="text-xs font-semibold leading-snug">{title}</p>
          <p className="text-xs leading-snug text-muted-foreground">{body}</p>
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">{actions}</div>
        </div>
      </div>
      {children}
    </section>
  )
}
