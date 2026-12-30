import { Fragment, useId, useLayoutEffect, useRef } from 'react'
import { Zap } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Toggle } from '@/components/ui/toggle'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { translateClaudeBuiltinModelDescription } from '../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import { translateGrokBuiltinModelDescription } from '../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-grok'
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
  /** Levels on the agent's longest list, when its models are known. */
  longestLevelCount?: number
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
// Context window choices belong to the current model; keeping a previous model's row only shows a dead control.
function withEarlierRows(
  earlier: readonly SessionOptionDescriptor[],
  current: readonly SessionOptionDescriptor[]
): readonly SessionOptionDescriptor[] {
  const gone = earlier.filter(
    (row) => row.id !== 'contextWindow' && !current.some((option) => option.id === row.id)
  )
  return gone.length === 0 ? current : sortNativeChatSessionOptions([...current, ...gone])
}

const isEffortLevels = (descriptor: SessionOptionDescriptor): boolean =>
  descriptor.category === 'thought_level' && descriptor.kind.type === 'select' && !descriptor.action

/** Speed renders as one chip (Fast on/off, or a tier list), so it shares the effort row. */
const isSpeedChip = (descriptor: SessionOptionDescriptor): boolean =>
  !descriptor.action &&
  ((descriptor.kind.type === 'boolean' && descriptor.id === 'fastMode') ||
    speedButtonTiers(descriptor) !== null)

const isFooterChip = (descriptor: SessionOptionDescriptor): boolean =>
  descriptor.id === 'ultracode' || isSpeedChip(descriptor)

function LevelSegment(props: {
  optionId: string
  isModel: boolean
  choice: SessionOptionSelectChoice
}): React.JSX.Element {
  const { optionId, isModel, choice } = props
  const t = useTranslate()
  const detailId = useId()
  const label = nativeChatSessionChoiceLabel(choice, say, optionId)
  const shortLabel = nativeChatSessionChoiceShortLabel(choice, say, optionId)
  const description = isModel
    ? translateGrokBuiltinModelDescription(
        choice.value,
        translateClaudeBuiltinModelDescription(choice.value, choice.description, t),
        t
      )
    : choice.description
  // What the segment's text leaves out: the full name behind an abbreviation, and the description.
  const detail = [label === shortLabel ? null : label, description].filter(Boolean).join(' ')
  // A choice with its own short text keeps its full label as the name, not only as a description.
  const name = choice.shortLabel ? label : undefined
  if (!detail) {
    return <ToggleGroupItem value={choice.value}>{shortLabel}</ToggleGroupItem>
  }
  return (
    <Tooltip>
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
        {description ? <div>{description}</div> : null}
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
        <Zap className={cn('size-3', !gone && descriptor.kind.currentValue && 'fill-current')} />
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
  // Speed always renders as a chip in the effort row's slot.
  if (speedButton) {
    return speedButton
  }
  if (descriptor.kind.type === 'boolean' && descriptor.id === 'ultracode') {
    return (
      <Toggle
        variant="chip"
        size="xs"
        pressed={!gone && descriptor.kind.currentValue}
        disabled={off}
        onPressedChange={onSet}
      >
        {say('ultracode')}
      </Toggle>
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
          <LevelSegment
            key={choice.value}
            optionId={descriptor.id}
            isModel={descriptor.category === 'model' || descriptor.id === 'model'}
            choice={choice}
          />
        ))}
      </ToggleGroup>
    </div>
  )
}

export function NativeChatSessionOptionRows({
  options,
  shownReason,
  longestLevelCount,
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
  const gone = (descriptor: SessionOptionDescriptor): boolean =>
    !options.some((option) => option.id === descriptor.id)
  const unshownReason = (descriptor: SessionOptionDescriptor): string | null => {
    const reason = nativeChatSessionOptionDisabledReason(descriptor.disabledReason, say)
    return reason && !descriptor.settable && reason !== shownReason ? reason : null
  }
  const reasonLine = (reason: string | null, key?: string): React.ReactNode =>
    reason ? (
      <div key={key} className="px-2 pb-1 text-xs text-muted-foreground">
        {reason}
      </div>
    ) : null
  const reasonRow = (descriptor: SessionOptionDescriptor): React.ReactNode =>
    reasonLine(unshownReason(descriptor))
  const renderEffort = (
    descriptor: SessionOptionDescriptor,
    part: 'slider' | 'ultracode'
  ): React.ReactNode => (
    <NativeChatEffortControl
      descriptor={descriptor}
      gone={gone(descriptor)}
      busy={pendingIds.has(descriptor.id)}
      reason={nativeChatSessionOptionDisabledReason(descriptor.disabledReason, say)}
      longestLevelCount={longestLevelCount}
      part={part}
      onSet={(value) => onSet(descriptor, value)}
    />
  )
  /** A footer row renders as its bare chip; its reason, if any, shows under the footer. */
  const renderRow = (descriptor: SessionOptionDescriptor, chip = false): React.ReactNode => (
    <NativeChatSessionOptionWriteGroup
      key={descriptor.id}
      busy={pendingIds.has(descriptor.id)}
      className={cn(chip && 'shrink-0')}
    >
      <div data-option-id={descriptor.id} className={cn(chip && 'flex items-center')}>
        <OptionRow
          descriptor={descriptor}
          layout={chip ? 'inline' : layout}
          gone={gone(descriptor)}
          onSet={(value) => onSet(descriptor, value)}
          onAction={() => onAction(descriptor)}
        />
        {chip ? null : reasonRow(descriptor)}
      </div>
    </NativeChatSessionOptionWriteGroup>
  )
  const effortRows = rows.filter(isEffortLevels)
  // Menu rows other than effort and speed stack below the footer; inline shows every row in it.
  const footerRows =
    layout === 'inline' ? rows.filter((row) => !isEffortLevels(row)) : rows.filter(isFooterChip)
  const restRows =
    layout === 'inline' ? [] : rows.filter((row) => !isEffortLevels(row) && !isFooterChip(row))
  const hasFooter = layout === 'inline' || effortRows.length > 0 || footerRows.length > 0
  const footer = (
    <div
      className={cn(
        'flex items-center gap-2.5',
        layout === 'inline' && divided && 'border-t border-border',
        layout === 'menu' && 'min-h-7 pl-2 pr-1'
      )}
    >
      {effortRows.length ? (
        effortRows.map((descriptor) => (
          <div key={descriptor.id} data-option-id={descriptor.id} className="contents">
            {renderEffort(descriptor, 'slider')}
          </div>
        ))
      ) : (
        <NativeChatNoEffortSlider />
      )}
      {/* The chips sit over an unseen Fast + Ultracode pair, so the track keeps one length for every agent. */}
      <div className="grid shrink-0 [&>*]:col-start-1 [&>*]:row-start-1">
        <div className="flex gap-1.5">
          <NativeChatEffortChipPlaceholder kind="fast" />
          <NativeChatEffortChipPlaceholder kind="ultracode" />
        </div>
        <div className="flex items-center justify-end gap-1.5">
          {effortRows.map((descriptor) => (
            <Fragment key={`${descriptor.id}:ultracode`}>
              {renderEffort(descriptor, 'ultracode')}
            </Fragment>
          ))}
          {footerRows.map((descriptor) => renderRow(descriptor, true))}
        </div>
      </div>
    </div>
  )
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
        {layout === 'inline' ? (
          footer
        ) : rows.length > 0 ? (
          <div className={cn(divided && 'border-t border-border', layout === 'menu' && 'p-1')}>
            <div
              className={cn(
                'flex flex-col',
                layout === 'menu' && 'gap-0.5',
                layout === 'settings' && 'gap-2.5'
              )}
            >
              {hasFooter ? (
                <div>
                  {footer}
                  {/* Controls sharing the row often share a reason; say it once. */}
                  {[...new Set([...effortRows, ...footerRows].map(unshownReason))].map((reason) =>
                    reasonLine(reason, reason ?? '')
                  )}
                </div>
              ) : null}
              {restRows.map((descriptor) => renderRow(descriptor))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
