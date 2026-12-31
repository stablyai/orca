import React from 'react'
import { Tag } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'

/** The workspace's tags: muted text on the meta line, or quiet chips when the card has no meta line. */
export function WorktreeCardTagChips({
  tags,
  inline = false
}: {
  tags: readonly string[]
  inline?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.sidebar.WorktreeCardTagChips.label', 'Tags')
  if (inline) {
    const joined = tags.join(', ')
    return (
      <span
        aria-label={label}
        title={joined}
        className="flex min-w-0 max-w-[55%] shrink-0 items-center gap-0.5 text-[11px] leading-3.75 text-muted-foreground"
      >
        <Tag className="size-2.5 shrink-0" />
        <span className="min-w-0 truncate">{joined}</span>
      </span>
    )
  }
  return (
    <div className="flex min-w-0 flex-wrap gap-1" aria-label={label}>
      {tags.map((tag) => (
        <Badge key={tag} variant="hostContext" className="max-w-[7rem]" title={tag}>
          <Tag />
          <span className="truncate">{tag}</span>
        </Badge>
      ))}
    </div>
  )
}
