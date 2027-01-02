import { useEffect, useState, useSyncExternalStore } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  classifyHostedReviewWriteFailure,
  toastHostedReviewWriteFailure
} from '../../hosted-review/provider-actions/hosted-review-write-failure'
import {
  propertyEditsFor,
  PropertySaveError,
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
  /** Names the host, account and exact review, so one review's edits never reach another. */
  reviewKey: string
  provider: 'github' | 'gitlab'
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
  /** Retry, after a read failed. */
  onReload: () => void
  /** A save ended, so the review is due one more read. */
  onChanged: () => void
} & Pick<PropertyEditsOwner<T>, 'save' | 'onSaved'>

type PropertyRead<T> = {
  /** Keep `data` the same array until a new read, which the edits start over from. */
  state: SidebarDetailState<T[]>
  /** When `state` was read. */
  readAt: number
  /** The size of each placeholder shown while loading. */
  skeletons: string[]
}

function PropertyValues(props: React.ComponentProps<'div'>): React.JSX.Element {
  return <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-2 py-0.5" {...props} />
}

function PropertyEditor<T>({
  loaded,
  readAt,
  ...props
}: PropertyEditorProps<T> & { loaded: readonly T[] | null; readAt: number }): React.JSX.Element {
  const t = useTranslate()
  const { kind, isShown = () => true } = props
  const owner: PropertyEditsOwner<T> = {
    save: props.save,
    onSaved: props.onSaved,
    onFailed: (failure, retry) => {
      // A save reported as failed can still have landed.
      props.onChanged()
      if (!retry) {
        return
      }
      const { reviewLabel, providerName } = localizedHostedReviewCopy(props.provider, t)
      toastHostedReviewWriteFailure(
        kind.copy.saveFailed,
        classifyHostedReviewWriteFailure(
          {
            message: readIpcErrorDetail(failure) ?? null,
            errorCode: failure instanceof PropertySaveError ? failure.errorCode : undefined
          },
          { reviewLabel, hostName: providerName }
        ),
        retry
      )
    }
  }
  const [edits] = useState(() =>
    propertyEditsFor(props.reviewKey, loaded ?? [], props.rules, owner, readAt)
  )
  useEffect(() => edits.setOwner(owner))
  useEffect(() => {
    if (loaded) {
      edits.rebase(loaded, readAt)
    }
  }, [edits, loaded, readAt])
  const { items, saving } = useSyncExternalStore(edits.subscribe, edits.getSnapshot)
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
  return (
    <PullRequestPropertyPicker
      kind={kind}
      applied={shown}
      saving={saving}
      boundary={props.boundary}
      loadChoices={props.loadChoices}
      onToggle={(item) => edits.toggle(item, props.single)}
    >
      {(trigger) => (
        <PropertyValues>
          {values}
          {trigger}
        </PropertyValues>
      )}
    </PullRequestPropertyPicker>
  )
}

function ReviewProperty<T>({
  state,
  skeletons,
  ...editor
}: PropertyEditorProps<T> & PropertyRead<T>): React.JSX.Element {
  const t = useTranslate()
  const { copy } = editor.kind
  // A save that landed while the row was away is known too.
  const [everLoaded, setEverLoaded] = useState(
    () => state.status === 'loaded' || editor.rules.inUse.has(editor.reviewKey)
  )
  if (state.status === 'loaded' && !everLoaded) {
    setEverLoaded(true)
  }
  // A hidden panel reads as loading, and a failed read as an error: what was loaded stays through both.
  if (everLoaded || state.status === 'loaded') {
    return <PropertyEditor {...editor} loaded={state.status === 'loaded' ? state.data : null} />
  }
  if (state.status === 'error') {
    return (
      <div role="alert" className="flex flex-wrap gap-x-2 py-1 text-muted-foreground">
        <span>{copy.loadFailed}</span>
        <Button type="button" variant="link-quiet" size="inlineInherit" onClick={editor.onReload}>
          {t('common.retry', 'Retry')}
        </Button>
        {state.message ? <p className="w-full text-xs wrap-anywhere">{state.message}</p> : null}
      </div>
    )
  }
  return (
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
  )
}

/** One Overview row: icon, then its values. The pane around it owns the 12px page edge. */
export function PullRequestPropertyRow<T>({
  icon: Icon,
  label,
  ...property
}: PropertyEditorProps<T> &
  PropertyRead<T> & { icon: LucideIcon; label: string }): React.JSX.Element {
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
      <ReviewProperty key={property.reviewKey} {...property} />
    </div>
  )
}
