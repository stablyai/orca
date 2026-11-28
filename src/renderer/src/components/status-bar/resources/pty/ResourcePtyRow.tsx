import { memo } from 'react'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { TooltipLabel, Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import type { ResourcePtyRow as PtyRow } from './resource-pty-view-model'
import { ResourcePtyDetails, resourcePtyBindingLabel } from './ResourcePtyDetails'
import { ptyTerminationReason } from './use-resource-pty-actions'

export const ResourcePtyRow = memo(function ResourcePtyRow({
  row,
  observedAt,
  unverifiable,
  ending,
  error,
  selected,
  onSelect,
  onEnd,
  onNavigate
}: {
  row: PtyRow
  observedAt: number | null
  unverifiable: boolean
  ending: boolean
  error?: string
  selected: boolean
  onSelect: (row: PtyRow) => void
  onEnd: (row: PtyRow) => void
  onNavigate: (tabId: string, paneKey: string | null) => void
}) {
  const t = useTranslate()
  useUiLanguageRevision()
  const endUnavailable = unverifiable
    ? t('resourceManager.pty.refreshBeforeEnd', 'End is unavailable until PTYs are refreshed.')
    : !row.session.incarnationId || !row.session.fencedTermination
      ? ptyTerminationReason('unsupported', t)
      : null
  const processName = row.session.foregroundProcess?.trim()
  const context = processName
    ? t('resourceManager.pty.lastProcess', 'Last seen process: {{process}}', {
        process: processName
      })
    : null
  const folder = !row.workspace ? row.session.cwd : null
  return (
    <div
      data-resource-pty-row={row.identity}
      data-selected={selected}
      className={cn('rounded-md px-2 py-1', selected && 'bg-accent text-accent-foreground')}
    >
      <Collapsible>
        <div className="flex min-w-0 items-center gap-1">
          <Checkbox
            className="ml-1"
            checked={selected}
            disabled={ending || !!endUnavailable}
            aria-label={t('resourceManager.pty.selectNamed', 'Select {{terminal}}', {
              terminal: row.label
            })}
            onCheckedChange={() => onSelect(row)}
          />
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="group min-w-0 flex-1 justify-start"
              aria-label={t('resourceManager.pty.detailsNamed', 'Details for {{terminal}}', {
                terminal: row.label
              })}
            >
              <ChevronRight className="size-3 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
              <span className="truncate text-xs">{row.label}</span>
            </Button>
          </CollapsibleTrigger>
          {row.binding === 'unbound' && (
            <span className="shrink-0 text-2xs text-muted-foreground">
              {resourcePtyBindingLabel(row.binding, t)}
            </span>
          )}
          {row.tabId && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('resourceManager.pty.openNamed', 'Open {{terminal}}', {
                    terminal: row.label
                  })}
                  onClick={() => {
                    if (row.tabId) {
                      onNavigate(row.tabId, row.paneKey)
                    }
                  }}
                >
                  <ArrowUpRight className="size-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {t('resourceManager.pty.goToTerminal', 'Go to terminal')}
              </TooltipContent>
            </Tooltip>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex" tabIndex={endUnavailable ? 0 : undefined}>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={ending || !!endUnavailable}
                  aria-label={t('resourceManager.pty.endNamed', 'End {{terminal}}', {
                    terminal: row.label
                  })}
                  onClick={() => onEnd(row)}
                >
                  {ending
                    ? t('resourceManager.pty.ending', 'Ending…')
                    : t('resourceManager.pty.endShort', 'End')}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {endUnavailable ??
                t('resourceManager.pty.endHint', 'End this terminal and its child processes.')}
            </TooltipContent>
          </Tooltip>
        </div>
        {(context || folder) && (
          <TooltipLabel label={folder || context || undefined}>
            <p className="truncate px-2.5 pb-1 text-xs text-muted-foreground">
              {context}
              {context && folder ? ' · ' : ''}
              {folder}
            </p>
          </TooltipLabel>
        )}
        <CollapsibleContent>
          <ResourcePtyDetails row={row} observedAt={observedAt} />
        </CollapsibleContent>
        {error && (
          <p role="alert" className="px-2.5 pb-1 text-xs text-destructive">
            {error}
          </p>
        )}
      </Collapsible>
    </div>
  )
})
