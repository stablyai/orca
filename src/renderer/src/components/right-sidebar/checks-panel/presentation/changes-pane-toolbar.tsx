import { useRef, useState } from 'react'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords,
  type ComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { ChevronDown, ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import type { ChangedFile } from '../review-actions/open-changed-file'
import { ChangedFileIcon, ChangedFileStatus } from './changes-pane-file'

export const PANE_TOOLBAR = 'flex h-10 shrink-0 items-center border-b border-border pr-2 pl-3'

// Why: toLowerCase misses İstanbul, a curly apostrophe, and a name macOS stores decomposed.
function changedFileJumpMatches(path: string, words: readonly ComposedSearchQuery[]): boolean {
  if (words.length === 0) {
    return true
  }
  const folded = foldSearchText(path)
  return words.every((word) => includesComposedSearchText(folded, word))
}

function FileJumpMenu({
  files,
  boundary,
  onJump,
  onFocusFile
}: {
  files: readonly ChangedFile[]
  boundary: HTMLElement | null
  onJump: (path: string) => void
  onFocusFile: (path: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const jumpedTo = useRef<string | null>(null)
  const searchWords = open ? toSearchWords(query) : []
  const shown = open
    ? searchWords.length === 0
      ? files
      : files.filter((file) => changedFileJumpMatches(file.path, searchWords))
    : []
  const label = t('auto.components.right.sidebar.SearchQueryRow.queryLabel', 'Search files')
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        setQuery('')
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost-muted-disclosure" size="menu-row" className="-ml-1.5">
          {t('auto.components.right.sidebar.SourceControl.scopeFileCount', '{{count}} files', {
            count: files.length,
            defaultValue_one: '{{count}} file'
          })}
          <ChevronDown aria-hidden="true" className="-ml-1 size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        tone="search"
        collisionBoundary={boundary ?? undefined}
        collisionPadding={{ left: 6, right: 20, bottom: 8 }}
        className="w-80 max-w-(--radix-popover-content-available-width)"
        onCloseAutoFocus={(event) => {
          if (jumpedTo.current) {
            event.preventDefault()
            onFocusFile(jumpedTo.current)
            jumpedTo.current = null
          }
        }}
      >
        <Command shouldFilter={false} surface="menu" label={label}>
          <CommandInput
            autoFocus
            variant="menu"
            placeholder={label}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList className="max-h-[min(20rem,calc(var(--radix-popover-content-available-height)-2.5rem))]">
            <CommandEmpty>
              {t(
                'auto.components.right.sidebar.source.control.content.status.1b6caf533d',
                'No matching files'
              )}
            </CommandEmpty>
            <CommandGroup>
              {shown.map((file) => (
                <CommandItem
                  key={file.path}
                  value={file.path}
                  title={file.path}
                  selection="menu"
                  density="search"
                  onSelect={() => {
                    jumpedTo.current = file.path
                    onJump(file.path)
                    setOpen(false)
                    setQuery('')
                  }}
                >
                  <ChangedFileIcon file={file} />
                  <span className="min-w-0 flex-1 truncate">{basename(file.path)}</span>
                  <ChangedFileStatus file={file} />
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

export function ChangesPaneToolbar({
  allFolded,
  onFoldAll,
  ...menu
}: React.ComponentProps<typeof FileJumpMenu> & {
  allFolded: boolean
  onFoldAll: (folded: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = allFolded
    ? t('auto.components.PullRequestPage.eb722a5a8c', 'Expand all')
    : t('auto.components.PullRequestPage.dd94111c18', 'Collapse all')
  const Icon = allFolded ? ChevronsUpDown : ChevronsDownUp
  return (
    <div className={PANE_TOOLBAR}>
      <FileJumpMenu {...menu} />
      <span className="flex-1" />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={label}
            onClick={() => onFoldAll(!allFolded)}
          >
            <Icon aria-hidden="true" className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
