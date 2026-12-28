import { useRef, useState } from 'react'
import { Check, Plus } from 'lucide-react'
import { filterPullRequestPickerOptions } from '@/components/github/PRFilterPickers'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { SidebarDetailState } from '../review-data/pull-request-sidebar-detail-state'

/** What the list offers, plus one line under it when the provider couldn't list everything. */
export type PropertyChoices<T> = { items: T[]; note?: string }

export type PropertyPickerKind<T> = {
  copy: Record<'edit' | 'search' | 'loading' | 'loadFailed' | 'saveFailed' | 'none', string>
  /** A `fixed` item can't be taken off once applied. */
  describe: (item: T) => { key: string; name: string; fixed?: boolean }
  /** Names are logins: long, and often typed with an @. */
  logins?: boolean
}

function PropertyOptions<T>({
  kind: { copy, describe, logins },
  items,
  applied,
  note,
  onToggle
}: {
  kind: PropertyPickerKind<T>
  items: T[]
  applied: readonly T[]
  note?: string
  onToggle: (item: T) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const byKey = new Map(items.map((item) => [describe(item).key, item]))
  const shown = filterPullRequestPickerOptions(
    [...byKey].map(([key, item]) => ({ key, primary: describe(item).name })),
    query,
    logins
  )
  return (
    <Command shouldFilter={false} density="model" surface="menu" className="h-auto min-h-0">
      <CommandInput
        autoFocus
        variant="menu"
        placeholder={copy.search}
        value={query}
        onValueChange={setQuery}
      />
      {shown.length === 0 ? (
        <p role="status" className="px-2.5 py-2 text-[13px] text-muted-foreground">
          {byKey.size === 0
            ? copy.none
            : t('auto.components.github.PRFilterPickers.noMatches', 'No matches')}
        </p>
      ) : null}
      <CommandList className="max-h-72 min-h-0">
        {shown.length > 0 ? (
          <CommandGroup>
            {shown.map(({ key, primary: name }) => {
              const item = byKey.get(key)
              const on = applied.find((other) => describe(other).key === key)
              return (
                <CommandItem
                  key={key}
                  value={key}
                  title={name}
                  disabled={on && describe(on).fixed}
                  selection="palette"
                  aria-checked={on !== undefined}
                  onSelect={() => item && onToggle(item)}
                >
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  {on ? (
                    <Check className="size-4 text-muted-foreground" aria-hidden="true" />
                  ) : null}
                </CommandItem>
              )
            })}
          </CommandGroup>
        ) : null}
      </CommandList>
      {note ? (
        <p className="border-t border-menu-separator px-2.5 py-2 text-[13px] text-muted-foreground">
          {note}
        </p>
      ) : null}
    </Command>
  )
}

/** The + button and its list. `children` is the row the list opens from, so picks never move it. */
export function PullRequestPropertyPicker<T>({
  kind,
  applied,
  saving,
  boundary,
  failure,
  loadChoices,
  onToggle,
  children
}: {
  kind: PropertyPickerKind<T>
  applied: readonly T[]
  saving: boolean
  /** The panel the list must stay inside. */
  boundary: Element | null
  failure: React.ReactNode
  loadChoices: () => Promise<PropertyChoices<T>>
  onToggle: (item: T) => void
  children: (trigger: React.ReactNode, open: boolean) => React.ReactElement
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [appliedAtOpen, setAppliedAtOpen] = useState(applied)
  const [choices, setChoices] = useState<SidebarDetailState<PropertyChoices<T>>>({
    status: 'loading'
  })
  const latestLoad = useRef(0)
  const { copy } = kind

  const load = (): void => {
    const thisLoad = ++latestLoad.current
    setChoices((current) => (current.status === 'loaded' ? current : { status: 'loading' }))
    loadChoices().then(
      (data) => {
        if (thisLoad === latestLoad.current) {
          setChoices({ status: 'loaded', data, empty: data.items.length === 0 })
        }
      },
      (error: unknown) => {
        if (thisLoad === latestLoad.current) {
          setChoices({
            status: 'error',
            message: readIpcErrorDetail(error) ?? copy.loadFailed
          })
        }
      }
    )
  }
  const changeOpen = (next: boolean): void => {
    setOpen(next)
    if (next) {
      setAppliedAtOpen(applied)
      load()
    }
  }

  const trigger = (
    <Tooltip>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted-disclosure"
            size="icon-xs"
            aria-label={copy.edit}
            aria-busy={saving || undefined}
          >
            {saving ? <LoadingSpinner className="size-4" /> : <Plus className="size-4" />}
          </Button>
        </PopoverTrigger>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {copy.edit}
      </TooltipContent>
    </Tooltip>
  )
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverAnchor asChild>{children(trigger, open)}</PopoverAnchor>
      <PopoverContent
        align="start"
        aria-label={copy.edit}
        collisionBoundary={boundary}
        collisionPadding={{ left: 12, right: 12 }}
        className={cn(
          'flex max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) flex-col',
          kind.logins ? 'w-64' : 'w-52'
        )}
      >
        {failure ? (
          <div className="border-b border-menu-separator px-2.5 py-2">{failure}</div>
        ) : null}
        {choices.status === 'loaded' ? (
          // What the review already has comes first, and stays put while the list is open.
          <PropertyOptions
            kind={kind}
            items={[...appliedAtOpen, ...choices.data.items]}
            note={choices.data.note}
            applied={applied}
            onToggle={onToggle}
          />
        ) : choices.status === 'loading' ? (
          <p
            role="status"
            className="flex items-center gap-2 px-2.5 py-2 text-[13px] text-muted-foreground"
          >
            <LoadingSpinner className="size-4" />
            {copy.loading}
          </p>
        ) : (
          <div role="alert" className="px-2.5 py-2 text-[13px] leading-5 text-muted-foreground">
            <span className="wrap-anywhere">{choices.message}</span>{' '}
            <Button type="button" variant="link-quiet" size="inlineInherit" onClick={load}>
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
