import React from 'react'
import { Copy } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { preventSecondaryMenuSelection } from '@/components/ui/prevent-secondary-menu-selection'
import { previewLineReplacement } from '../content-search/search-replace-text'
import type { SearchMatch } from '../../../../../../shared/file-search/code-search-types'
import type { SearchResultsReplaceProps } from './useFileSearchReplace'
import type { NameMatch } from './name-match-results'

export function matchReplacementPreview(
  replace: SearchResultsReplaceProps | undefined,
  match: SearchMatch
): string | undefined {
  if (!replace?.compiled) {
    return undefined
  }
  // Why: a long match is clipped in the result line, so its casing can differ from the real match.
  if (match.displayMatchLength !== undefined && match.displayMatchLength < match.matchLength) {
    return undefined
  }
  return (
    previewLineReplacement(
      replace.compiled,
      match.lineContent,
      match.displayColumn ?? match.column,
      match.displayMatchLength ?? match.matchLength
    ) ?? undefined
  )
}

export function RowActionButton({
  label,
  onClick,
  children
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            onClick={(event) => {
              event.stopPropagation()
              onClick()
            }}
          >
            {children}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

export function CopyPathMenu({
  children,
  copyValue,
  label
}: {
  children: React.ReactElement
  copyValue: string
  label: string
}): React.JSX.Element {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent onPointerUpCapture={preventSecondaryMenuSelection}>
        <ContextMenuItem onClick={() => window.api.ui.writeClipboardText(copyValue)}>
          <Copy className="size-3.5" />
          {label}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function HighlightedName({ match }: { match: NameMatch }): React.JSX.Element {
  const parts: React.ReactNode[] = []
  let cursor = 0
  for (const [start, end] of match.ranges) {
    if (start > cursor) {
      parts.push(match.name.slice(cursor, start))
    }
    parts.push(
      <mark key={start} className="rounded-[2px] bg-annotation-highlight/30 px-0 text-foreground">
        {match.name.slice(start, end)}
      </mark>
    )
    cursor = end
  }
  if (cursor < match.name.length) {
    parts.push(match.name.slice(cursor))
  }
  return <>{parts}</>
}

export function searchOptionClassName(active: boolean): string {
  return cn(
    'flex w-full cursor-default items-center rounded-sm px-2 text-xs',
    // Light accent nearly matches the sidebar, so the keyboard row mixes in foreground there.
    active
      ? 'bg-foreground/10 text-foreground dark:bg-accent dark:text-accent-foreground'
      : 'hover:bg-foreground/5 dark:hover:bg-accent/50'
  )
}

/** Left mouse would move focus out of the field; opening hands focus to the editor instead. */
export function keepSearchFieldFocus(event: React.MouseEvent): void {
  if (event.button === 0) {
    event.preventDefault()
  }
}
