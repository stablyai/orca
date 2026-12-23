import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import React, { useState } from 'react'
import { Check } from 'lucide-react'
import { GitHubLabelColorDot } from '@/components/github/github-label-chip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useRepoLabelsBySlug } from '@/lib/work-items/github/useGitHubSlugMetadata'
import { useTranslate } from '@/i18n/use-translate'
import { getGitHubLabelColor } from '../../../../../shared/github/work-items/label-colors'

export function LabelsEditor({
  owner,
  repo,
  host,
  selected,
  disabled,
  sourceTarget,
  onChange
}: {
  owner: string
  repo: string
  host?: string
  selected: string[]
  disabled?: boolean
  sourceTarget: RuntimeClientTarget
  onChange: (add: string[], remove: string[]) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const metadata = useRepoLabelsBySlug(open ? owner : null, open ? repo : null, sourceTarget, host)
  return (
    <Popover open={open} onOpenChange={(o) => !disabled && setOpen(o)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className="rounded-md border border-border/50 bg-muted/30 px-2 py-0.5 text-[11px] hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-muted/30"
        >
          {t('auto.components.github.project.slug.dialog.LabelsEditor.a7b182fcda', 'Labels:')}
          {selected.length === 0
            ? t('auto.components.github.project.slug.dialog.LabelsEditor.1a5366b5be', 'none')
            : selected.join(', ')}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64" wheelScroll>
        <div className="popover-scroll-content scrollbar-sleek p-1">
          {metadata.loading ? (
            <div className="px-2 py-1 text-xs text-muted-foreground">
              {t('auto.components.github.project.slug.dialog.LabelsEditor.34dd57d6c8', 'Loading…')}
            </div>
          ) : (
            metadata.data.map((name) => {
              const isOn = selected.includes(name)
              return (
                <button
                  key={name}
                  type="button"
                  className="flex w-full items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted/50"
                  onClick={() => {
                    if (isOn) {
                      void onChange([], [name])
                    } else {
                      void onChange([name], [])
                    }
                  }}
                >
                  <Check className={cn('size-3 shrink-0', isOn ? 'opacity-100' : 'opacity-0')} />
                  <GitHubLabelColorDot color={getGitHubLabelColor(metadata.labelColors, name)} />
                  <span className="min-w-0 truncate">{name}</span>
                </button>
              )
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
