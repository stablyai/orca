import { GitHubLabelColorDot } from '@/components/github/github-label-chip'
import { cn } from '@/lib/class-names'
import type { LinearIssue } from '#shared/linear/issue-types'
import { getGitHubLabelColor } from '#shared/github/work-items/label-colors'

export function LinearLabelChip({
  name,
  colors,
  className
}: {
  name: string
  colors: LinearIssue['labelColors']
  className: string
}): React.JSX.Element {
  const color = getGitHubLabelColor(colors, name)
  return (
    <span
      className={cn(
        'inline-flex min-w-0 items-center gap-1 rounded-full border border-border/50 bg-muted/35 px-1.5 py-0.5 text-muted-foreground',
        className
      )}
    >
      {color ? <GitHubLabelColorDot color={color} /> : null}
      <span className="truncate">{name}</span>
    </span>
  )
}
