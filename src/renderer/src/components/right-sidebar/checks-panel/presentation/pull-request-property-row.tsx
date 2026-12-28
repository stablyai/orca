import { useEffect, useState, useSyncExternalStore } from 'react'
import { TriangleAlert, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  propertyEditsFor,
  type PropertyEditsOwner,
  type PropertyRules
} from '../review-data/pull-request-property-edits'
import type { SidebarDetailState } from '../review-data/pull-request-sidebar-detail-state'
import {
  PullRequestPropertyPicker,
  type PropertyChoices,
  type PropertyPickerKind
} from './pull-request-property-picker'

type PropertyEditorProps<T> = {
  /** The exact review shown; its edits always go to it. */
  reviewKey: string
  kind: PropertyPickerKind<T>
  rules: PropertyRules<T>
  canEdit: boolean
  /** A pick replaces whatever is on. */
  single?: boolean
  /** The panel the list must stay inside. */
  boundary: Element | null
  isShown?: (item: T) => boolean
  renderValue: (item: T) => React.ReactNode
  loadChoices: () => Promise<PropertyChoices<T>>
  onReload: () => void
} & Pick<PropertyEditsOwner<T>, 'save' | 'onSaved'>

function PropertyValues(props: React.ComponentProps<'div'>): React.JSX.Element {
  return <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-2 py-0.5" {...props} />
}

function PropertyEditor<T>({
  loaded,
  ...props
}: PropertyEditorProps<T> & { loaded: readonly T[] }): React.JSX.Element {
  const t = useTranslate()
  const { kind, isShown = () => true } = props
  const owner: PropertyEditsOwner<T> = {
    save: props.save,
    onSaved: props.onSaved,
    onFailed: (error, shown) => {
      props.onReload()
      if (!shown) {
        toast.error(kind.copy.saveFailed, { description: error })
      }
    },
    errorText: (failure) => readIpcErrorDetail(failure) ?? kind.copy.saveFailed
  }
  const [edits] = useState(() => propertyEditsFor(props.reviewKey, loaded, props.rules, owner))
  useEffect(() => edits.setOwner(owner))
  useEffect(() => edits.rebase(loaded), [edits, loaded])
  const { items, saving, error } = useSyncExternalStore(edits.subscribe, edits.getSnapshot)
  const shown = items.filter(isShown)
  const values = shown.map(props.renderValue)
  if (!props.canEdit) {
    return (
      <PropertyValues>
        {values.length > 0 ? (
          values
        ) : (
          <span className="text-muted-foreground">{kind.copy.none}</span>
        )}
      </PropertyValues>
    )
  }
  const failure = error ? (
    <div role="alert" className="flex w-full items-start gap-2 text-[13px] leading-5">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">
        {error}{' '}
        <Button
          type="button"
          variant="link-quiet"
          size="inlineInherit"
          onClick={() => edits.retry()}
        >
          {t('common.retry', 'Retry')}
        </Button>
      </span>
    </div>
  ) : null
  return (
    <PullRequestPropertyPicker
      kind={kind}
      applied={shown}
      saving={saving}
      boundary={props.boundary}
      failure={failure}
      loadChoices={props.loadChoices}
      onToggle={(item) => edits.toggle(item, props.single)}
    >
      {(trigger, open) => (
        <PropertyValues>
          {values}
          {trigger}
          {open ? null : failure}
        </PropertyValues>
      )}
    </PullRequestPropertyPicker>
  )
}

/** One Overview row: icon, then its values. The pane around it owns the 12px page edge. */
export function PullRequestPropertyRow<T>({
  icon: Icon,
  label,
  state,
  skeletons,
  ...editor
}: PropertyEditorProps<T> & {
  icon: LucideIcon
  label: string
  state: SidebarDetailState<T[]>
  /** The size of each placeholder shown while loading. */
  skeletons: string[]
}): React.JSX.Element {
  const t = useTranslate()
  const { copy } = editor.kind
  return (
    <div
      role="group"
      aria-label={label}
      className="@container/property grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3 text-[13px] leading-5"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="flex h-7 items-center justify-center text-muted-foreground">
            <Icon className="size-4" aria-hidden="true" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      {state.status === 'loading' ? (
        <PropertyValues role="status" aria-label={copy.loading}>
          {skeletons.map((size, index) => (
            <span
              key={index}
              className={cn(
                size,
                'animate-in rounded-full bg-muted-foreground/20 fade-in-0 fill-mode-backwards delay-150 motion-reduce:animate-none dark:bg-muted-foreground/15'
              )}
            />
          ))}
        </PropertyValues>
      ) : state.status === 'error' ? (
        <PropertyValues>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="text-muted-foreground">{copy.loadFailed}</span>
            </TooltipTrigger>
            <TooltipContent>{state.message}</TooltipContent>
          </Tooltip>
          <Button type="button" variant="link-quiet" size="inlineInherit" onClick={editor.onReload}>
            {t('common.retry', 'Retry')}
          </Button>
        </PropertyValues>
      ) : (
        <PropertyEditor key={editor.reviewKey} loaded={state.data} {...editor} />
      )}
    </div>
  )
}
