import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { dismissVisibleSparsePresetEditor } from '@/components/sparse/sparse-preset-draft'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import type { StartPageWorkspaceOptions } from '@/lib/workspace/creation/start-page-composer-props'
import { focusStartPageField } from '@/lib/workspace/creation/start-page-field-focus'
import type { Worktree } from '#shared/worktree/types'
import {
  placeBranch,
  PlaceIcon,
  placeName,
  StartPagePlacementMenu,
  type PlacementActions,
  type PlacementLeave
} from './StartPagePlacementMenu'
import {
  useAsksForDefaultPlace,
  StartPageDefaultPlaceQuestion,
  type ChatStart
} from './StartPageDefaultPlaceQuestion'
import { StartPageOptionsPanel } from './StartPageOptionsPanel'

type Page = 'menu' | 'options'

const FIRST_FIELD: Record<Page, string> = {
  menu: '[cmdk-input]',
  options: '[data-start-page-options] :is(button[role="combobox"], input, textarea)'
}

/** Where the page's thread goes, with a new workspace's options one step further in. */
export function StartPagePlacementChip({
  value,
  workspaces,
  isGit,
  options,
  ...actions
}: PlacementActions & {
  value: Worktree | null
  workspaces: readonly Worktree[]
  isGit: boolean
  options: StartPageWorkspaceOptions
}): React.JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [search, setSearch] = useState('')
  const open = menuOpen || options.open
  const [asked, setAsked] = useState<{ startIn: ChatStart; placeId?: string } | null>(null)
  const canAsk = useAsksForDefaultPlace() && workspaces.length > 0
  if (asked && (!canAsk || asked.placeId !== value?.id)) {
    setAsked(null)
  }
  // Kept while the popover fades out, so it doesn't change on its way.
  const [page, setPage] = useState<Page>('menu')
  const nextPage = options.open ? 'options' : 'menu'
  if (open && page !== nextPage) {
    setPage(nextPage)
  }
  const [turns, setTurns] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const sizeBefore = useRef<{ width: number; height: number } | null>(null)
  // Where typing goes on once the popover has closed.
  const picked = useRef<PlacementLeave | null>(null)

  const focusPage = (): void =>
    content.current?.querySelector<HTMLElement>(FIRST_FIELD[page])?.focus({ preventScroll: true })
  const turnPage = (turn: () => void): void => {
    const { offsetWidth: width = 0, offsetHeight: height = 0 } = content.current ?? {}
    sizeBefore.current = { width, height }
    setTurns(true)
    setMenuOpen(true)
    turn()
  }
  useLayoutEffect(() => {
    const popover = content.current
    const before = sizeBefore.current
    sizeBefore.current = null
    if (!popover || !before) {
      return
    }
    popover.style.minHeight = ''
    popover.querySelector<HTMLElement>(FIRST_FIELD[page])?.focus({ preventScroll: true })
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      popover.animate(
        [
          // react-doctor-disable-next-line react-doctor/no-layout-property-animation -- one 200ms resize per click, on a small popover.
          { width: `${before.width}px`, height: `${before.height}px` },
          // react-doctor-disable-next-line react-doctor/no-layout-property-animation -- one 200ms resize per click, on a small popover.
          { width: `${popover.offsetWidth}px`, height: `${popover.offsetHeight}px` }
        ],
        { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
      )
    }
  }, [page])

  const close = (next: PlacementLeave | null): void => {
    picked.current = next
    setMenuOpen(false)
    if (options.open) {
      options.onToggle()
    }
  }

  const name = placeName(value, isGit, t)
  const branch = placeBranch(value, isGit, options.base)
  const changed = value === null && options.changed
  const place = branch ? `${name}, ${branch}` : name
  // The menu names the main checkout; its branch is enough once chosen.
  const [title, hint] = value && branch ? [branch, name] : [name, branch]
  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setAsked(null)
            setSearch('')
            setTurns(false)
            setMenuOpen(true)
          } else {
            close(null)
          }
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                ref={trigger}
                type="button"
                variant="choice-chip"
                size="xs"
                aria-label={
                  changed
                    ? t('startPage.whereWithOptions', 'Where: {{place}}, options set', { place })
                    : t('startPage.where', 'Where: {{place}}', { place })
                }
                className="max-w-56 min-w-0"
              >
                {value?.isMainWorktree ? null : <PlaceIcon row={value} isGit={isGit} />}
                <span className="truncate">{title}</span>
                {changed ? <span className="size-1 shrink-0 rounded-full bg-current" /> : null}
                <ChevronDown
                  className={cn(
                    'size-3 opacity-60 transition-transform duration-150 motion-reduce:transition-none',
                    open && 'rotate-180'
                  )}
                />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          {hint && !open ? (
            <TooltipContent side="top" sideOffset={4}>
              {hint}
            </TooltipContent>
          ) : null}
        </Tooltip>
        <PopoverContent
          ref={content}
          align="start"
          tone="menu"
          wheelScroll={page === 'options'}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            focusPage()
          }}
          onKeyDown={(event) => {
            // The page's own shortcut only looks inside the page.
            if (
              page === 'options' &&
              options.onSubmit &&
              !event.repeat &&
              isScreenSubmitShortcut(event) &&
              event.target instanceof Node &&
              content.current?.contains(event.target)
            ) {
              event.preventDefault()
              close('task')
              options.onSubmit()
            }
          }}
          onEscapeKeyDown={(event) => {
            if (dismissVisibleSparsePresetEditor(content.current)) {
              event.preventDefault()
            } else if (page === 'menu' && search !== '') {
              event.preventDefault()
              setSearch('')
            }
          }}
          onCloseAutoFocus={(event) => {
            const next = picked.current
            picked.current = null
            if (!next && page === 'menu') {
              return
            }
            event.preventDefault()
            const { activeElement } = document
            const isFocusFree =
              activeElement === document.body || content.current?.contains(activeElement)
            // The search takes focus itself.
            if (next === 'task' || (!next && isFocusFree)) {
              focusStartPageField(trigger.current?.closest('[data-start-page]:not([hidden])'))
            }
          }}
        >
          <div
            key={page}
            className={cn(
              'max-w-(--radix-popover-content-available-width)',
              page === 'menu' ? 'w-72' : 'w-88',
              turns && 'animate-in duration-200 fade-in-0 motion-reduce:animate-none',
              turns && (page === 'menu' ? 'slide-in-from-left-4' : 'slide-in-from-right-4')
            )}
          >
            {page === 'menu' ? (
              <StartPagePlacementMenu
                {...actions}
                onChange={(row, startIn) => {
                  setAsked(startIn && canAsk ? { startIn, placeId: row?.id } : null)
                  actions.onChange(row)
                }}
                value={value}
                workspaces={workspaces}
                isGit={isGit}
                hasOptions={options.changed}
                search={search}
                onSearch={setSearch}
                onOpenOptions={() => turnPage(actions.onOpenOptions)}
                leaveFor={close}
              />
            ) : (
              <StartPageOptionsPanel
                onBack={() => {
                  setSearch('')
                  turnPage(options.onToggle)
                }}
              >
                {options.content}
              </StartPageOptionsPanel>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {asked ? (
        <StartPageDefaultPlaceQuestion
          startIn={asked.startIn}
          onDone={() => {
            setAsked(null)
            focusStartPageField(trigger.current?.closest('[data-start-page]:not([hidden])'))
          }}
        />
      ) : null}
    </>
  )
}
