import { useId, useLayoutEffect, useRef } from 'react'
import { Zap } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Toggle } from '@/components/ui/toggle'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { sortNativeChatSessionOptions } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-snapshot'
import {
  isReadOnlySessionOptionValue,
  type SessionOptionDescriptor,
  type SessionOptionSelectChoice,
  type SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionChoiceLabel,
  nativeChatSessionChoiceShortLabel,
  nativeChatSessionOptionActionLabel,
  nativeChatSessionOptionDisabledReason,
  nativeChatSessionOptionLabel
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import { NativeChatSessionSpeedButton } from './NativeChatSessionSpeedButton'
import { speedButtonTiers } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-speed-tiers'
import {
  NativeChatEffortChipPlaceholder,
  NativeChatEffortControl,
  NativeChatNoEffortSlider
} from './NativeChatEffortControl'

type NativeChatSessionOptionRowsProps = {
  /** The current model's options, in display order. */
  options: readonly SessionOptionDescriptor[]
  /** A reason already shown above the list, so a row does not repeat it. */
  shownReason: string | null
  /** Each pending descriptor holds only its own controls. */
  pendingIds: ReadonlySet<string>
  onSet: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
  /** A value-less action; it has nothing to show in place, so it closes the picker. */
  onAction: (descriptor: SessionOptionDescriptor) => void
  /** False when the caller already separates these rows from what sits above them. */
  divided?: boolean
  /** Settings grids provide their own inset and spacing; inline puts levels, unlabeled, left of the rest on one line. */
  layout?: 'menu' | 'settings' | 'inline'
}

// Retain missing rows disabled for this visit so model changes cannot slide the picker under the pointer.
function withEarlierRows(
  earlier: readonly SessionOptionDescriptor[],
  current: readonly SessionOptionDescriptor[]
): readonly SessionOptionDescriptor[] {
  const gone = earlier.filter((row) => !current.some((option) => option.id === row.id))
  return gone.length === 0 ? current : sortNativeChatSessionOptions([...current, ...gone])
}

const isEffortLevels = (descriptor: SessionOptionDescriptor): boolean =>
  descriptor.category === 'thought_level' && descriptor.kind.type === 'select' && !descriptor.action

const isSpeedRow = (descriptor: SessionOptionDescriptor): boolean =>
  descriptor.id === 'fastMode' || descriptor.id === 'serviceTier'

function LevelSegment(props: {
  optionId: string
  choice: SessionOptionSelectChoice
}): React.JSX.Element {
  const { optionId, choice } = props
  const detailId = useId()
  const label = nativeChatSessionChoiceLabel(choice, say, optionId)
  const shortLabel = nativeChatSessionChoiceShortLabel(choice, say, optionId)
  // What the segment's text leaves out: the full name behind an abbreviation, and the description.
  const detail = [label === shortLabel ? null : label, choice.description].filter(Boolean).join(' ')
  // A choice with its own short text keeps its full label as the name, not only as a description.
  const name = choice.shortLabel ? label : undefined
  if (!detail) {
    return <ToggleGroupItem value={choice.value}>{shortLabel}</ToggleGroupItem>
  }
  return (
    <Tooltip>
      {/* Wrap the tooltip trigger so its data-state cannot replace the segment’s on/off state. */}
      <TooltipTrigger asChild>
        <span className="inline-flex">
          {/* Link the full description directly; the tooltip links only its wrapper while open. */}
          <ToggleGroupItem value={choice.value} aria-label={name} aria-describedby={detailId}>
            {shortLabel}
          </ToggleGroupItem>
          <span id={detailId} className="sr-only">
            {detail}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        <div>{label}</div>
        {choice.description ? <div>{choice.description}</div> : null}
      </TooltipContent>
    </Tooltip>
  )
}

function OptionRow(props: {
  descriptor: SessionOptionDescriptor
  layout: 'menu' | 'settings' | 'inline'
  /** Kept from an earlier model in this visit; the current one does not offer it. */
  gone: boolean
  onSet: (value: SessionOptionValue) => void
  onAction: () => void
}): React.JSX.Element {
  const { descriptor, layout, gone, onSet, onAction } = props
  const labelId = useId()
  const label = nativeChatSessionOptionLabel(descriptor, say)
  const off = gone || !descriptor.settable
  if (descriptor.action?.type === 'toggle-command') {
    return (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={off}
        className="w-full justify-start"
        onClick={onAction}
      >
        {nativeChatSessionOptionActionLabel(descriptor, say)}
      </Button>
    )
  }
  if (descriptor.action) {
    return (
      <div
        className={cn(
          'flex min-h-7 items-center justify-between gap-3',
          layout === 'menu' && 'pl-2'
        )}
      >
        <span className="text-xs text-muted-foreground">{label}</span>
        <Button type="button" variant="ghost" size="xs" disabled={off} onClick={onAction}>
          {nativeChatSessionOptionActionLabel(descriptor, say)}
        </Button>
      </div>
    )
  }
  // Every agent's speed is one button: Fast on/off for two modes, a list for more.
  const speed = speedButtonTiers(descriptor)
  const speedButton =
    descriptor.kind.type === 'boolean' && descriptor.id === 'fastMode' ? (
      <Toggle
        variant="chip"
        size="xs"
        pressed={!gone && descriptor.kind.currentValue}
        disabled={off}
        onPressedChange={onSet}
      >
        <Zap className="size-3" />
        {say('fast')}
      </Toggle>
    ) : speed && descriptor.kind.type === 'select' ? (
      <NativeChatSessionSpeedButton
        label={say('speed')}
        standard={speed.standard}
        tiers={speed.tiers}
        current={gone ? undefined : descriptor.kind.currentValue}
        disabled={off}
        onSet={onSet}
      />
    ) : null
  if (speedButton) {
    return layout === 'inline' ? (
      speedButton
    ) : (
      <div
        className={cn(
          'flex min-h-7 items-center justify-between gap-3 text-xs text-muted-foreground',
          layout === 'menu' && 'px-2'
        )}
      >
        {say('speed')}
        {speedButton}
      </div>
    )
  }
  if (descriptor.kind.type === 'boolean') {
    return (
      <label
        className={cn(
          'flex min-h-7 items-center justify-between gap-3 text-xs text-muted-foreground',
          layout === 'menu' && 'px-2'
        )}
      >
        {label}
        <Switch
          checked={!gone && descriptor.kind.currentValue}
          disabled={off}
          onCheckedChange={onSet}
        />
      </label>
    )
  }
  const current = descriptor.kind.currentValue
  const only = descriptor.kind.choices[0]
  if (only && isReadOnlySessionOptionValue(descriptor)) {
    // A row kept from the previous model names no value under this one, as a switched-off row.
    return (
      <div
        className={cn(
          'flex min-h-7 items-center justify-between gap-3 text-xs',
          layout === 'menu' && 'px-2'
        )}
      >
        <span className="text-muted-foreground">{label}</span>
        {gone ? null : (
          <span className="text-foreground">
            {nativeChatSessionChoiceLabel(only, say, descriptor.id)}
          </span>
        )}
      </div>
    )
  }
  return (
    <div
      className={cn(
        'flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1',
        layout === 'menu' && 'pl-2'
      )}
    >
      <span id={labelId} className="text-xs text-muted-foreground">
        {label}
      </span>
      <ToggleGroup
        type="single"
        variant="segmented"
        size="xs"
        density={layout === 'inline' ? 'compact' : 'default'}
        spacing={0.5}
        role="radiogroup"
        aria-labelledby={labelId}
        value={gone ? '' : (current ?? '')}
        disabled={off}
        onValueChange={(value) => {
          // Radix reports a press on the level in use as an empty value; it is still a press.
          const pressed = value || current
          if (pressed) {
            onSet(pressed)
          }
        }}
        // Why -ml-2: a wrapped group lines its first label up under the row's.
        className={cn('flex-wrap', layout !== 'inline' && '-ml-2')}
      >
        {descriptor.kind.choices.map((choice) => (
          <LevelSegment key={choice.value} optionId={descriptor.id} choice={choice} />
        ))}
      </ToggleGroup>
    </div>
  )
}

export function NativeChatSessionOptionRows({
  options,
  shownReason,
  pendingIds,
  onSet,
  onAction,
  divided = true,
  layout = 'menu'
}: NativeChatSessionOptionRowsProps): React.JSX.Element {
  const shown = useRef(options)
  const rows = withEarlierRows(shown.current, options)
  // Why after commit: a render React throws away must not leave a row behind.
  useLayoutEffect(() => {
    shown.current = rows
  })
  const frame = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  // Animate measured height as model options change, matching the model list’s size transition.
  useLayoutEffect(() => {
    const frameElement = frame.current
    const contentElement = content.current
    if (!frameElement || !contentElement) {
      return
    }
    const publish = (): void => {
      frameElement.style.setProperty('--option-rows-height', `${contentElement.offsetHeight}px`)
    }
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(contentElement)
    return () => observer.disconnect()
  }, [])
  return (
    <div
      ref={frame}
      className={cn(
        // Why clip with a margin: the effort thumb's focus halo reaches 4px past the row.
        'h-(--option-rows-height) shrink-0 overflow-clip [overflow-clip-margin:4px] transition-[height] duration-150 ease-out motion-reduce:transition-none',
        layout === 'settings' && rows.length === 0 && 'hidden'
      )}
    >
      <div ref={content}>
        {rows.length > 0 || layout === 'inline' ? (
          <div className={cn(divided && 'border-t border-border', layout === 'menu' && 'p-1')}>
            <div
              className={cn(
                // Inline is one footer line: effort, then Fast and Ultracode in fixed slots.
                layout === 'inline' ? 'flex items-center gap-1.5' : 'flex flex-col',
                layout === 'menu' && 'gap-0.5',
                layout === 'settings' && 'gap-2.5'
              )}
            >
              {layout === 'inline' && !rows.some(isEffortLevels) ? (
                <NativeChatNoEffortSlider className="order-1 mr-1" />
              ) : null}
              {layout === 'inline' && !rows.some(isSpeedRow) ? (
                <NativeChatEffortChipPlaceholder kind="fast" className="order-2" />
              ) : null}
              {(layout === 'inline'
                ? [...rows.filter(isEffortLevels), ...rows.filter((row) => !isEffortLevels(row))]
                : rows
              ).map((descriptor) => {
                const reason = nativeChatSessionOptionDisabledReason(descriptor.disabledReason, say)
                const gone = !options.some((option) => option.id === descriptor.id)
                const busy = pendingIds.has(descriptor.id)
                const reasonRow =
                  reason && !descriptor.settable && reason !== shownReason ? (
                    <div className="px-2 pb-1 text-xs text-muted-foreground">{reason}</div>
                  ) : null
                if (isEffortLevels(descriptor)) {
                  const control = (
                    <NativeChatEffortControl
                      descriptor={descriptor}
                      gone={gone}
                      busy={busy}
                      inline={layout === 'inline'}
                      reason={reason}
                      part={layout === 'inline' ? 'slider' : undefined}
                      onSet={(value) => onSet(descriptor, value)}
                    />
                  )
                  return layout === 'inline' ? (
                    <div key={descriptor.id} data-option-id={descriptor.id} className="contents">
                      {control}
                    </div>
                  ) : (
                    <div key={descriptor.id} data-option-id={descriptor.id}>
                      <div
                        className={cn(
                          'flex min-h-7 items-center gap-2.5',
                          layout === 'menu' && 'pl-2 pr-1'
                        )}
                      >
                        <span className="sr-only">
                          {nativeChatSessionOptionLabel(descriptor, say)}
                        </span>
                        {control}
                      </div>
                      {reasonRow}
                    </div>
                  )
                }
                return (
                  <NativeChatSessionOptionWriteGroup
                    key={descriptor.id}
                    busy={busy}
                    className={cn(layout === 'inline' && 'order-2 shrink-0')}
                  >
                    <div data-option-id={descriptor.id}>
                      <OptionRow
                        descriptor={descriptor}
                        layout={layout}
                        gone={gone}
                        onSet={(value) => onSet(descriptor, value)}
                        onAction={() => onAction(descriptor)}
                      />
                      {layout === 'inline' ? null : reasonRow}
                    </div>
                  </NativeChatSessionOptionWriteGroup>
                )
              })}
              {layout === 'inline'
                ? rows
                    .filter(isEffortLevels)
                    .map((descriptor) => (
                      <NativeChatEffortControl
                        key={`${descriptor.id}:ultracode`}
                        descriptor={descriptor}
                        gone={!options.some((option) => option.id === descriptor.id)}
                        busy={pendingIds.has(descriptor.id)}
                        inline
                        reason={null}
                        part="ultracode"
                        onSet={(value) => onSet(descriptor, value)}
                      />
                    ))
                : null}
              {layout === 'inline' && !rows.some(isEffortLevels) ? (
                <NativeChatEffortChipPlaceholder kind="ultracode" className="order-3" />
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
