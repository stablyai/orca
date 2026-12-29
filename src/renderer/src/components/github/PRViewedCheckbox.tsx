import { Badge } from '@/components/ui/badge'
import React from 'react'
import { Check, History, LoaderCircle } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

export function PRViewedCheckbox({
  checked,
  changedSinceViewed,
  pending,
  filePath,
  onToggle
}: {
  checked: boolean
  changedSinceViewed?: boolean
  pending: boolean
  filePath: string
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {changedSinceViewed && (
        <>
          <Badge variant="secondary" className="hidden @md:inline-flex">
            {t('github.viewed.changed', 'Changed since viewed')}
          </Badge>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex @md:hidden">
                <History
                  role="img"
                  aria-label={t('github.viewed.changed', 'Changed since viewed')}
                  className="size-3.5 text-muted-foreground"
                />
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('github.viewed.changed', 'Changed since viewed')}
            </TooltipContent>
          </Tooltip>
        </>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            role="checkbox"
            data-viewed-path={filePath}
            aria-checked={checked}
            aria-label={
              checked
                ? t('github.viewed.unmarkFile', 'Unmark {{path}} as viewed', {
                    path: filePath
                  })
                : t('github.viewed.markFile', 'Mark {{path}} as viewed', { path: filePath })
            }
            disabled={pending}
            onClick={(event) => {
              event.stopPropagation()
              onToggle()
            }}
            className={cn(
              'flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] text-muted-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              checked && 'text-foreground',
              pending && 'cursor-default opacity-60'
            )}
          >
            <span
              className={cn(
                'flex size-4 items-center justify-center rounded-sm border transition-colors',
                checked
                  ? 'border-foreground bg-foreground text-background'
                  : 'border-muted-foreground/50 bg-background text-transparent'
              )}
            >
              {pending ? (
                <LoaderCircle className="size-3 animate-spin text-muted-foreground" />
              ) : checked ? (
                <Check className="size-3" strokeWidth={3} />
              ) : null}
            </span>
            <span>{t('auto.components.GitHubItemDialog.af924014f8', 'Viewed')}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {checked
            ? t('auto.components.GitHubItemDialog.ba8e329d92', 'Unmark viewed')
            : t('auto.components.GitHubItemDialog.16c1abe76c', 'Mark viewed')}
        </TooltipContent>
      </Tooltip>
    </>
  )
}
