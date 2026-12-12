import type React from 'react'

/** Top placement: nav, bots and projects sit in full-height columns across the band instead of one narrow stack. */
export function SidebarTopBand({
  nav,
  bots,
  projects,
  footer,
  projectsFirst
}: {
  nav: React.ReactNode
  bots: React.ReactNode
  projects: React.ReactNode
  footer: React.ReactNode
  projectsFirst: boolean
}): React.JSX.Element {
  const botsColumn = bots ? (
    <div className="flex min-h-0 w-[38%] min-w-56 max-w-[560px] shrink-0 flex-col border-r border-worktree-sidebar-border">
      {bots}
    </div>
  ) : null
  const projectsColumn = <div className="flex min-h-0 min-w-0 flex-1 flex-col">{projects}</div>
  return (
    <div data-sidebar-top-band="" className="flex h-full min-h-0 w-full flex-row overflow-hidden">
      <div className="flex min-h-0 w-52 shrink-0 flex-col border-r border-worktree-sidebar-border">
        <div className="worktree-sidebar-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
          {nav}
        </div>
        <div className="shrink-0">{footer}</div>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-row">
        {projectsFirst ? (
          <>
            {projectsColumn}
            {botsColumn}
          </>
        ) : (
          <>
            {botsColumn}
            {projectsColumn}
          </>
        )}
      </div>
    </div>
  )
}
