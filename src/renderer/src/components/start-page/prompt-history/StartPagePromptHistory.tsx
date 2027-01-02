import { useMemo, useRef, useState, type SyntheticEvent } from 'react'
import { Ellipsis, History, Image as ImageIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { copyAgentLaunchPrompt } from '@/lib/agent-session/launch/prompt/copy-agent-launch-prompt'
import { cn } from '@/lib/class-names'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { startPageTaskTitle } from '../start-page-title'
import {
  clearSentPrompts,
  removeSentPrompt,
  restoreSentPrompt,
  setPromptHistoryEnabled
} from '../../native-chat/prompt-history/prompt-history'
import type { SentPrompt } from '../../native-chat/prompt-history/prompt-history-storage'
import { sentPromptText } from '../../native-chat/prompt-history/sent-prompt-pastes'
import { nativeChatImageLabelCopy } from '../../native-chat/media/images/native-chat-image-label'

function useHistoryActions(): { label: string; run: () => void }[] {
  const t = useTranslate()
  return [
    {
      label: t('startPage.promptHistory.clear', 'Clear prompt history'),
      run: () => void clearSentPrompts()
    },
    {
      label: t('startPage.promptHistory.turnOff', 'Turn off prompt history'),
      run: () => void setPromptHistoryEnabled(false)
    }
  ]
}

function HistoryContextItems(): React.JSX.Element {
  return (
    <>
      {useHistoryActions().map(({ label, run }) => (
        <ContextMenuItem key={label} onSelect={run}>
          {label}
        </ContextMenuItem>
      ))}
    </>
  )
}

/** The right-click actions, where they can be seen and reached by keyboard or touch. */
function HistoryOptionsButton(): React.JSX.Element {
  const t = useTranslate()
  const actions = useHistoryActions()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted-disclosure"
          size="icon-xs"
          aria-label={t('startPage.promptHistory.options', 'Prompt history options')}
          className="-mr-1.5 ml-2 shrink-0"
          // The list would take these as its own.
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Ellipsis className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map(({ label, run }) => (
          <DropdownMenuItem key={label} onSelect={run}>
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The box's top right corner while nothing is written: the last prompts, to use again. */
export function StartPagePromptHistory({
  draftScopeKey,
  prompts,
  visible,
  open,
  onOpenChange
}: {
  draftScopeKey: string
  prompts: readonly SentPrompt[]
  visible: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('startPage.promptHistory.label', 'Recent prompts')
  const [query, setQuery] = useState('')
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setQuery('')
        onOpenChange(next)
      }}
    >
      <ContextMenu>
        <span
          className={cn(
            'group/history absolute top-1.5 right-1.5 flex transition-opacity duration-100 motion-reduce:transition-none',
            // Kept in place, so a closing list has something to hang from.
            !visible && 'pointer-events-none invisible opacity-0'
          )}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <ContextMenuTrigger asChild>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted-disclosure"
                    size="icon-xs"
                    data-start-page-prompt-history=""
                    aria-label={label}
                    className="pointer-coarse:size-11"
                  >
                    {/* Rarely needed, so it stays fainter than the placeholder until it is reached for. */}
                    <History className="size-3.5 text-chat-foreground-faint opacity-50 group-hover/history:opacity-100 group-has-[:focus-visible]/history:opacity-100 group-has-[[aria-expanded=true]]/history:opacity-100" />
                  </Button>
                </PopoverTrigger>
              </ContextMenuTrigger>
            </TooltipTrigger>
            {open ? null : (
              <TooltipContent side="top" sideOffset={4}>
                <span className="flex items-center gap-2">
                  {label}
                  <ShortcutKeyCombo keys={['↑']} />
                </span>
              </TooltipContent>
            )}
          </Tooltip>
        </span>
        <ContextMenuContent
          onCloseAutoFocus={(event) => {
            // Both actions take the button away, and the keyboard with it.
            event.preventDefault()
            focusOpenStartPage()
          }}
        >
          <HistoryContextItems />
        </ContextMenuContent>
      </ContextMenu>
      <PopoverContent
        align="end"
        tone="search"
        aria-label={label}
        className="w-96 max-w-(--radix-popover-content-available-width)"
        onEscapeKeyDown={(event) => {
          if (query !== '') {
            event.preventDefault()
            setQuery('')
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const { activeElement } = document
          if (
            activeElement === document.body ||
            (event.target instanceof Node && event.target.contains(activeElement))
          ) {
            focusOpenStartPage()
          }
        }}
      >
        <PromptHistoryList
          prompts={prompts}
          query={query}
          onQuery={setQuery}
          onPick={(prompt) => {
            setQuery('')
            restoreSentPrompt(draftScopeKey, prompt)
            onOpenChange(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

function PromptHistoryList({
  prompts,
  query,
  onQuery,
  onPick
}: {
  prompts: readonly SentPrompt[]
  query: string
  onQuery: (query: string) => void
  onPick: (prompt: SentPrompt) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [highlighted, setHighlighted] = useState('')
  const [menu, setMenu] = useState<{ open: boolean; row: SentPrompt | null }>({
    open: false,
    row: null
  })
  const [now] = useState(Date.now)
  const rows = useMemo(
    () =>
      prompts.map((prompt) => {
        const title = startPageTaskTitle(prompt.draft, t)
        return {
          prompt,
          title,
          searched: foldSearchText(`${title}\n${sentPromptText(prompt)}\n${prompt.sentTo ?? ''}`)
        }
      }),
    [prompts, t]
  )
  const searchWords = toSearchWords(query)
  const found = searchWords.length
    ? rows.filter(({ searched }) =>
        searchWords.every((word) => includesComposedSearchText(searched, word))
      )
    : rows
  // Read on the press: a long press on a touch screen opens the menu with no event of its own.
  const aimMenu = ({ target }: SyntheticEvent): void => {
    const id =
      target instanceof Element && target.closest('[cmdk-item]')?.getAttribute('data-value')
    const row = prompts.find((prompt) => prompt.id === id) ?? null
    setMenu((now) => ({ ...now, row }))
    if (row) {
      setHighlighted(row.id)
    }
  }
  const openRowMenu = (): void => {
    const row = list.current?.querySelector('[cmdk-item][data-selected="true"]')
    const rect = row?.getBoundingClientRect()
    if (row && rect) {
      row.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 24,
          clientY: rect.top + 24
        })
      )
    }
  }
  const searchLabel = t('startPage.promptHistory.search', 'Search recent prompts')
  const menuText = menu.row ? sentPromptText(menu.row) : ''
  return (
    <Command
      // cmdk names the search field after this, not after its own label.
      label={searchLabel}
      shouldFilter={false}
      surface="menu"
      value={highlighted}
      onValueChange={(next) => {
        if (!menu.open) {
          setHighlighted(next)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
          event.preventDefault()
          openRowMenu()
        }
      }}
    >
      <CommandInput
        ref={search}
        variant="search"
        value={query}
        onValueChange={onQuery}
        trailing={<HistoryOptionsButton />}
        placeholder={searchLabel}
      />
      <ContextMenu onOpenChange={(open) => setMenu((now) => ({ ...now, open }))}>
        <ContextMenuTrigger asChild onPointerDownCapture={aimMenu} onContextMenuCapture={aimMenu}>
          <CommandList
            ref={list}
            className="max-h-[min(21.875rem,calc(var(--radix-popover-content-available-height,100vh)-2.5rem))] scroll-py-1.5"
          >
            <CommandEmpty>
              {t('startPage.promptHistory.noMatches', 'No matching prompts')}
            </CommandEmpty>
            <CommandGroup variant="search">
              {found.map(({ prompt, title }) => (
                <CommandItem key={prompt.id} value={prompt.id} onSelect={() => onPick(prompt)}>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="line-clamp-2 text-[13px] leading-4 break-words">{title}</span>
                    <span className="flex min-w-0 gap-1 text-2xs text-muted-foreground">
                      {prompt.sentTo ? (
                        <>
                          <span className="truncate">{prompt.sentTo}</span>
                          <span aria-hidden="true">·</span>
                        </>
                      ) : null}
                      <span className="shrink-0">
                        {formatUiShortTimeAgo(prompt.draft.savedAt, intlLocale, now)}
                      </span>
                      {prompt.draft.images.length > 0 ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="flex shrink-0 items-center gap-1">
                            <ImageIcon aria-hidden="true" className="size-3" />
                            {nativeChatImageLabelCopy(t).imageCount(prompt.draft.images.length)}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </ContextMenuTrigger>
        <ContextMenuContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            search.current?.focus({ preventScroll: true })
          }}
        >
          {menu.row ? (
            <>
              {menuText ? (
                <ContextMenuItem onSelect={() => void copyAgentLaunchPrompt(menuText)}>
                  {t('startPage.promptHistory.copy', 'Copy prompt')}
                </ContextMenuItem>
              ) : null}
              <ContextMenuItem onSelect={() => menu.row && void removeSentPrompt(menu.row.id)}>
                {t('startPage.promptHistory.remove', 'Remove from history')}
              </ContextMenuItem>
              <ContextMenuSeparator />
            </>
          ) : null}
          <HistoryContextItems />
        </ContextMenuContent>
      </ContextMenu>
    </Command>
  )
}
