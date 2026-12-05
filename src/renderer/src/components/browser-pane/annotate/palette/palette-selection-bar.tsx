import { Copy, MessageSquarePlus, Scissors, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { BrowserGrabPayload } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { elementSelectionKey, selectedElementChipLabel } from '../grab/browser-multi-selection'
import type { BrowserAnnotateTool } from './browser-annotate-tool-types'

/** Floating selection strip shown while multiple elements are accumulated in Grab or Annotate mode. */
export function BrowserAnnotateSelectionBar({
  selectedPayloads,
  activeTool,
  onAnnotate,
  onCopy,
  onCut,
  onRemove,
  onClear
}: {
  selectedPayloads: readonly BrowserGrabPayload[]
  activeTool: BrowserAnnotateTool
  onAnnotate: () => void
  onCopy: () => void
  onCut: () => void
  onRemove: (index: number) => void
  onClear: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (selectedPayloads.length === 0) {
    return null
  }
  const modLabel = getShortcutPlatform() === 'darwin' ? '⌘' : 'Ctrl+'
  return (
    <div
      data-browser-annotate-selection-bar=""
      role="region"
      aria-label={t('browser.annotateSelection.label', 'Selected elements')}
      className={cn(
        'pointer-events-auto absolute top-3 left-1/2 z-40 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-1.5 rounded-xl border border-floating-border bg-floating-surface px-2 py-1 text-xs text-popover-foreground shadow-[0_10px_27px_rgba(0,0,0,0.22),0_1px_2px_rgba(0,0,0,0.12)] backdrop-blur-[14px] backdrop-saturate-[1.4]'
      )}
    >
      <div className="scrollbar-sleek flex max-w-[36rem] min-w-0 items-center gap-1 overflow-x-auto py-0.5">
        {selectedPayloads.map((item, index) => (
          <span
            key={elementSelectionKey(item)}
            title={item.target.selector}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-muted/70 py-0.5 pr-1 pl-1.5 text-2xs text-foreground"
          >
            <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-primary text-3xs font-semibold text-primary-foreground">
              {index + 1}
            </span>
            <span className="font-mono text-3xs text-muted-foreground">{item.target.tagName}</span>
            <span className="max-w-28 truncate font-medium">{selectedElementChipLabel(item)}</span>
            <button
              type="button"
              onClick={() => onRemove(index)}
              aria-label={t('browser.annotateSelection.remove', 'Remove element {{index}}', {
                index: index + 1
              })}
              className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
      </div>
      <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />
      <div className="flex shrink-0 items-center gap-1">
        {activeTool === 'annotate' ? (
          <Button size="xs" onClick={onAnnotate}>
            <MessageSquarePlus className="size-3.5" />
            {t('browser.annotateSelection.annotateCount', 'Annotate ({{count}})', {
              count: selectedPayloads.length
            })}
          </Button>
        ) : null}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="xs"
              variant="outline"
              onClick={onCopy}
              aria-label={t('browser.annotateSelection.copy', 'Copy selected elements')}
            >
              <Copy className="size-3.5" />
              {t('browser.annotatePalette.copy', 'Copy')}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('browser.annotateSelection.copyTooltip', 'Copy selected elements ({{mod}}C)', {
              mod: modLabel
            })}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={onCut}
              aria-label={t('browser.annotateSelection.cut', 'Cut selected elements')}
            >
              <Scissors className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('browser.annotateSelection.cutTooltip', 'Cut selected elements ({{mod}}X)', {
              mod: modLabel
            })}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={onClear}
              aria-label={t('browser.annotateSelection.clear', 'Clear selection')}
            >
              <X className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('browser.annotateSelection.clear', 'Clear selection')}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
