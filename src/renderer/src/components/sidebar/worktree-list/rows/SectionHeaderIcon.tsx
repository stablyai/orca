import type React from 'react'
import { cn } from '@/lib/class-names'
import { RepoIconGlyph } from '@/components/repo/repo-icon'
import { RepoMark } from '@/components/repo/RepoMark'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { SidebarHeaderVisual } from './header-visuals'

/** A project's mark, or the glyph of the status, group or list the header names. */
export function SectionHeaderIcon({
  repo,
  showsRepoColor,
  visual,
  className
}: {
  repo: Repo | undefined
  showsRepoColor: boolean
  visual: SidebarHeaderVisual
  className?: string
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-[4px]',
        showsRepoColor ? 'text-muted-foreground' : visual.tone,
        className
      )}
    >
      {repo && showsRepoColor ? (
        // Same resolved mark as the workspace cards, so auto colors and clash boxes match.
        <RepoMark repo={repo} size="md" />
      ) : repo ? (
        <RepoIconGlyph repoIcon={repo.repoIcon} className="size-4" iconClassName="size-3.5" />
      ) : (
        <visual.icon className="size-3" />
      )}
    </div>
  )
}
