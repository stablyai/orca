import { useState } from 'react'
import { Ban, ArrowRightToLine, Ellipsis } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { LINEAR_CLOSED_STATE_TYPES, type LinearIssue } from '#shared/linear/issue-types'

export function LinearBlockingIndicator({
  issue
}: {
  issue: LinearIssue
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const links = issue.blockingRelations
  if (!links || LINEAR_CLOSED_STATE_TYPES.includes(issue.state.type)) {
    return null
  }
  const { blockedBy, blocks, partial } = links
  const details = [
    blockedBy.length
      ? t('auto.components.TaskPage.linearBlockedBy', 'Blocked by {{issues}}', {
          issues: blockedBy.join(', ')
        })
      : null,
    blocks.length
      ? t('auto.components.TaskPage.linearBlocks', 'Blocks {{issues}}', {
          issues: blocks.join(', ')
        })
      : null,
    partial
      ? t(
          'auto.components.TaskPage.linearMoreRelations',
          'Some relations could not be checked. Open Linear for the full list.'
        )
      : null
  ].filter(Boolean)
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-expanded={open}
          onClick={(event) => {
            // A tap has no hover. Keep the detail open without opening the surrounding issue.
            event.preventDefault()
            event.stopPropagation()
            setOpen(true)
          }}
          aria-label={details.join(' · ')}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-sm font-sans text-xs tabular-nums text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {blockedBy.length ? (
            <span className="inline-flex items-center gap-0.5 text-destructive">
              <Ban className="size-3.5" />
              {blockedBy.length}
            </span>
          ) : null}
          {blocks.length ? (
            <span className="inline-flex items-center gap-0.5">
              <ArrowRightToLine className="size-3.5" />
              {blocks.length}
            </span>
          ) : null}
          {partial ? <Ellipsis className="size-3.5" /> : null}
        </button>
      </TooltipTrigger>
      <TooltipContent>
        {details.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </TooltipContent>
    </Tooltip>
  )
}
