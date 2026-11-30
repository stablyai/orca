import React, { useMemo } from 'react'
import { ChevronRight, Copy } from 'lucide-react'
import { basename, dirname } from '@/lib/path'
import { cn } from '@/lib/class-names'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip'
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem
} from '@/components/ui/context-menu'
import { normalizeSearchFileMatchCount } from '../../../../../../shared/file-search/search-match-count'
import { searchMatchLineParts } from '../../../../../../shared/file-search/search-match-line-parts'
import type {
  SearchFileResult,
  SearchMatch
} from '../../../../../../shared/file-search/code-search-types'
import { useTranslate } from '@/i18n/use-translate'

export function ToggleButton({
  active,
  onClick,
  title,
  children,
  ariaExpanded,
  ariaControls,
  highlighted
}: {
  /** Pressed state; omit for a plain action, such as Clear. */
  active?: boolean
  onClick: () => void
  title: string
  children: React.ReactNode
  ariaExpanded?: boolean
  ariaControls?: string
  /** Tints like pressed without toggle semantics, e.g. a disclosure whose filters are set. */
  highlighted?: boolean
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="muted-field-icon"
          size="icon-xs"
          className="shrink-0"
          onClick={onClick}
          aria-label={title}
          aria-pressed={active}
          aria-expanded={ariaExpanded}
          aria-controls={ariaControls}
          data-active={highlighted || undefined}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {title}
      </TooltipContent>
    </Tooltip>
  )
}

export function FileResultRow({
  fileResult,
  onToggleCollapse,
  collapsed
}: {
  fileResult: SearchFileResult
  onToggleCollapse: () => void
  collapsed: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const fileName = basename(fileResult.relativePath)
  const parentDir = dirname(fileResult.relativePath)
  const dirPath = parentDir === '.' ? '' : parentDir
  const matchCount = normalizeSearchFileMatchCount(fileResult)

  return (
    <div className="pt-1.5">
      <TooltipProvider>
        <Tooltip>
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className="group h-auto w-full justify-start gap-1 px-2 py-0.5 text-left has-[>svg]:px-3 inline-flex shrink-0 cursor-pointer items-center whitespace-nowrap font-medium text-sm outline-none transition-[color,background-color,opacity] hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:hover:bg-accent/50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
                  aria-expanded={!collapsed}
                  onClick={onToggleCollapse}
                >
                  <ChevronRight
                    className={cn(
                      'size-3 flex-shrink-0 text-muted-foreground transition-transform',
                      !collapsed && 'rotate-90',
                      'motion-reduce:transition-none'
                    )}
                  />
                  {React.createElement(FileTypeIcon, {
                    filePath: fileResult.relativePath,
                    className: 'size-3.5 flex-shrink-0 text-muted-foreground'
                  })}
                  <div className="min-w-0 flex-1 text-xs">
                    <span className="min-w-0 block truncate">
                      <span className="text-foreground">{fileName}</span>
                      {dirPath && (
                        <span className="ml-1.5 text-[11px] text-muted-foreground">{dirPath}</span>
                      )}
                    </span>
                  </div>
                  <span className="text-[10px] text-muted-foreground flex-shrink-0 bg-muted/80 rounded-full px-1.5">
                    {matchCount}
                  </span>
                </button>
              </TooltipTrigger>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem
                onClick={() => window.api.ui.writeClipboardText(fileResult.relativePath)}
              >
                <Copy className="size-3.5" />
                {t('auto.components.right.sidebar.SearchResultItems.3596b9668d', 'Copy Path')}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
          {/* Preserve the full path in a tooltip because the row label truncates. */}
          <TooltipContent side="top" sideOffset={6}>
            {fileResult.relativePath}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  )
}

export function MatchResultRow({
  match,
  relativePath,
  onClick
}: {
  match: SearchMatch
  relativePath: string
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { lineContent, column, matchLength, displayColumn, displayMatchLength } = match
  const parts = useMemo(
    () =>
      searchMatchLineParts({
        lineContent,
        column,
        matchLength,
        displayColumn,
        displayMatchLength
      }),
    [lineContent, column, matchLength, displayColumn, displayMatchLength]
  )

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          className="min-h-[18px] h-auto w-full justify-start gap-1 py-px pr-2 pl-7 text-left inline-flex shrink-0 cursor-pointer items-center whitespace-nowrap font-medium text-sm outline-none transition-[color,background-color,opacity] hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:hover:bg-accent/50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          onMouseDown={(event) => {
            // Prevent sidebar focus so the browser cannot restore it after the editor opens.
            if (event.button === 0) {
              event.preventDefault()
            }
          }}
          onClick={onClick}
        >
          <span className="text-3xs text-muted-foreground flex-shrink-0 tabular-nums mt-px">
            {match.line}
          </span>
          <span className="text-xs flex min-w-0 flex-1 items-baseline overflow-hidden whitespace-pre">
            <span className="text-muted-foreground min-w-0 truncate">{parts.before}</span>
            {parts.match && (
              <span className="bg-annotation-highlight/30 text-foreground rounded-sm max-w-full flex-shrink-0 truncate">
                {parts.match}
              </span>
            )}
            <span className="text-muted-foreground min-w-0 truncate">{parts.after}</span>
          </span>
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onClick={() => window.api.ui.writeClipboardText(`${relativePath}#L${match.line}`)}
        >
          <Copy className="size-3.5" />
          {t('auto.components.right.sidebar.SearchResultItems.cc06595a3b', 'Copy Line Path')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
