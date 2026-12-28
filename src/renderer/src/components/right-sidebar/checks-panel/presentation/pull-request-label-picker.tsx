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
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { HostedReviewLabel } from '#shared/rpc-contract/source-control/hosted-review-params'
import type { SidebarDetailState } from '../review-data/pull-request-sidebar-detail-state'

type LabelChoices = SidebarDetailState<HostedReviewLabel[]>

function LabelOptions({
  labels,
  applied,
  onToggle
}: {
  labels: HostedReviewLabel[]
  applied: readonly HostedReviewLabel[]
  onToggle: (label: HostedReviewLabel) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const byName = new Map(labels.map((label) => [label.name, label]))
  const shown = filterPullRequestPickerOptions(
    [...byName.keys()].map((name) => ({ key: name, primary: name })),
    query
  )
  return (
    <Command shouldFilter={false} density="model" surface="menu" className="h-auto min-h-0">
      <CommandInput
        autoFocus
        variant="menu"
        placeholder={t('pullRequestSidebar.searchLabels', 'Search labels')}
        value={query}
        onValueChange={setQuery}
      />
      {shown.length === 0 ? (
        <p role="status" className="px-2.5 py-2 text-[13px] text-muted-foreground">
          {byName.size === 0
            ? t('auto.components.github.PRFilterSections.de26e2eb06', 'No labels')
            : t('auto.components.github.PRFilterPickers.noMatches', 'No matches')}
        </p>
      ) : null}
      <CommandList className="max-h-72 min-h-0">
        {shown.length > 0 ? (
          <CommandGroup>
            {shown.map(({ key: name }) => {
              const label = byName.get(name)
              const on = applied.some((other) => other.name === name)
              return (
                <CommandItem
                  key={name}
                  value={name}
                  title={name}
                  selection="palette"
                  aria-checked={on}
                  onSelect={() => label && onToggle(label)}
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
    </Command>
  )
}

/** The + button and its list. `children` is the row the list opens from, so picks never move it. */
export function PullRequestLabelPicker({
  applied,
  saving,
  boundary,
  failure,
  loadChoices,
  onToggle,
  children
}: {
  applied: readonly HostedReviewLabel[]
  saving: boolean
  /** The panel the list must stay inside. */
  boundary: Element | null
  failure: React.ReactNode
  loadChoices: () => Promise<HostedReviewLabel[]>
  onToggle: (label: HostedReviewLabel) => void
  children: (trigger: React.ReactNode, open: boolean) => React.ReactElement
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [appliedAtOpen, setAppliedAtOpen] = useState(applied)
  const [choices, setChoices] = useState<LabelChoices>({ status: 'loading' })
  const latestLoad = useRef(0)
  const editLabel = t('auto.components.GitHubItemDialog.4ba0132f37', 'Edit labels')

  const load = (): void => {
    const thisLoad = ++latestLoad.current
    setChoices((current) => (current.status === 'loaded' ? current : { status: 'loading' }))
    loadChoices().then(
      (data) => {
        if (thisLoad === latestLoad.current) {
          setChoices({ status: 'loaded', data, empty: data.length === 0 })
        }
      },
      (error: unknown) => {
        if (thisLoad === latestLoad.current) {
          setChoices({
            status: 'error',
            message:
              readIpcErrorDetail(error) ??
              t('pullRequestSidebar.couldNotLoadLabels', "Couldn't load labels")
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
            aria-label={editLabel}
            aria-busy={saving || undefined}
          >
            {saving ? <LoadingSpinner className="size-4" /> : <Plus className="size-4" />}
          </Button>
        </PopoverTrigger>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {editLabel}
      </TooltipContent>
    </Tooltip>
  )
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverAnchor asChild>{children(trigger, open)}</PopoverAnchor>
      <PopoverContent
        align="start"
        aria-label={editLabel}
        collisionBoundary={boundary}
        collisionPadding={{ left: 12, right: 12 }}
        className="flex max-h-(--radix-popover-content-available-height) w-52 max-w-(--radix-popover-content-available-width) flex-col"
      >
        {failure ? (
          <div className="border-b border-menu-separator px-2.5 py-2">{failure}</div>
        ) : null}
        {choices.status === 'loaded' ? (
          // The labels already on the review come first, and stay put while the list is open.
          <LabelOptions
            labels={[...appliedAtOpen, ...choices.data]}
            applied={applied}
            onToggle={onToggle}
          />
        ) : choices.status === 'loading' ? (
          <p
            role="status"
            className="flex items-center gap-2 px-2.5 py-2 text-[13px] text-muted-foreground"
          >
            <LoadingSpinner className="size-4" />
            {t('auto.components.LinearItemDrawer.cddd9b04a7', 'Loading labels')}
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
