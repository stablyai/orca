import { memo } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import type { ResourcePtyRow as PtyRow } from './resource-pty-view-model'
import { ResourcePtyDetails, resourcePtyBindingLabel } from './ResourcePtyDetails'
import { ptyTerminationReason } from './use-resource-pty-actions'
import { RESOURCE_ROW_CLS } from '../popover/resource-usage-metrics'

// Row inset 8px + 12px icon column + 6px gap, plus 18px per level: details and errors start under the name.
const UNDER_NAME_PAD_PX = 26

export const ResourcePtyRow = memo(function ResourcePtyRow({
  row,
  level,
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
  /** Indent level; the checkbox fills that level's 12px icon column. */
  level: number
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
      className={cn('rounded-md', selected && 'bg-accent text-accent-foreground')}
    >
      <Collapsible>
        <div className={RESOURCE_ROW_CLS}>
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5"
            style={{ paddingInlineStart: level * 18 }}
          >
            <Checkbox
              size="sm"
              checked={selected}
              disabled={ending || !!endUnavailable}
              aria-label={t('resourceManager.pty.selectNamed', 'Select {{terminal}}', {
                terminal: row.label
              })}
              onCheckedChange={() => onSelect(row)}
            />
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:underline"
              >
                {/* Why: the name reads as "Details for zsh"; the visible tag and context stay in the button's name. */}
                <span className="sr-only">
                  {t('resourceManager.pty.detailsNamed', 'Details for {{terminal}}', {
                    terminal: row.label
                  })}
                </span>
                <span
                  className="min-w-0 max-w-[70%] shrink-0 truncate"
                  title={row.label}
                  aria-hidden
                >
                  {row.label}
                </span>
                {row.binding === 'unbound' && (
                  <span className="shrink-0 text-2xs text-muted-foreground">
                    {resourcePtyBindingLabel(row.binding, t)}
                  </span>
                )}
                {(context || folder) && (
                  <span
                    className="min-w-0 shrink-[3] truncate text-2xs text-muted-foreground"
                    title={folder || context || undefined}
                  >
                    {context}
                    {context && folder ? ' · ' : ''}
                    {folder}
                  </span>
                )}
              </button>
            </CollapsibleTrigger>
          </div>
          <div
            className={cn(
              '-mr-2 flex shrink-0 items-center',
              !ending &&
                'can-hover:opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100'
            )}
          >
            {row.tabId && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost-muted"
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
        </div>
        <CollapsibleContent>
          <div className="pe-2" style={{ paddingInlineStart: UNDER_NAME_PAD_PX + level * 18 }}>
            <ResourcePtyDetails row={row} observedAt={observedAt} />
          </div>
        </CollapsibleContent>
        {error && (
          <p
            role="alert"
            className="pe-2 pb-1 text-2xs text-destructive"
            style={{ paddingInlineStart: UNDER_NAME_PAD_PX + level * 18 }}
          >
            {error}
          </p>
        )}
      </Collapsible>
    </div>
  )
})
