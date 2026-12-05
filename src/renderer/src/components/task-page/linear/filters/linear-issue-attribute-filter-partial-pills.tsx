import React from 'react'
import { X } from 'lucide-react'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { LinearIssueFilterSectionKey } from './linear-issue-attribute-filter-sections'

export function LinearFilterPartialPills({
  pills,
  onClearFacet
}: {
  pills: readonly {
    key: LinearIssueFilterSectionKey
    label: string
    value: string
  }[]
  onClearFacet: (key: LinearIssueFilterSectionKey) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (pills.length === 0) {
    return null
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {pills.map((pill) => (
        <span
          key={pill.key}
          className="inline-flex h-6 items-center gap-1 rounded-full border border-border/60 bg-muted/50 pl-2 pr-1 text-2xs text-foreground"
        >
          <span className="text-muted-foreground">{pill.label}:</span>
          <span className="max-w-[160px] truncate font-medium">{pill.value}</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="rounded-sm text-muted-foreground underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                {t(
                  'auto.components.linear-issue-attribute-filter-dropdowns.partialCoverage',
                  'partial'
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t(
                'auto.components.linear-issue-attribute-filter-dropdowns.partialCoverageTitle',
                'Some teams may be left out of this filter. Open Filters for details.'
              )}
            </TooltipContent>
          </Tooltip>
          <button
            type="button"
            aria-label={t(
              'auto.components.linear-issue-attribute-filter-dropdowns.removeFilter',
              'Remove {{value0}} filter',
              { value0: pill.label }
            )}
            onClick={() => onClearFacet(pill.key)}
            className="rounded-full p-0.5 text-muted-foreground transition hover:bg-muted hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
    </div>
  )
}
