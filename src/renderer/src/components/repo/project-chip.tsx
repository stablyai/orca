import type React from 'react'
import { RepoIconGlyph } from '@/components/repo/repo-icon'
import { cn } from '@/lib/class-names'
import { isBareRepoMark, useRepoMarkAppearance, type RepoMarkRepo } from './RepoMark'

/** A project's mark and name on Activity surfaces, resolved like the project header's RepoMark. */
export function ProjectChip({
  repo,
  className,
  ...props
}: { repo: RepoMarkRepo } & Omit<React.ComponentProps<'span'>, 'children'>): React.JSX.Element {
  const appearance = useRepoMarkAppearance(repo)
  return (
    <span
      {...props}
      className={cn(
        'inline-flex h-4 max-w-24 shrink-0 items-center justify-center gap-0.5 rounded-[4px] border border-worktree-sidebar-border bg-worktree-sidebar-accent/55 px-0.5',
        className
      )}
    >
      {/* Why: emoji glyphs scale with font size (0.9em), so pin it to fit the 12px icon box. */}
      <span className="inline-flex size-3 shrink-0 items-center justify-center text-2xs text-muted-foreground">
        <RepoIconGlyph
          repoIcon={appearance.icon}
          color={isBareRepoMark(appearance) ? undefined : appearance.color}
          className="size-full"
          iconClassName="size-3"
        />
      </span>
      <span className="min-w-0 truncate text-3xs leading-3.5 text-muted-foreground lowercase">
        {repo.displayName}
      </span>
    </span>
  )
}
