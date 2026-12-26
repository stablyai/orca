import { ChevronDown, Clock, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { RelayFailureReason, RelaySlot } from '#shared/bots/bot-model-relay'
import type { BotModelRelayRuntimeState, RelayCooldown } from '#shared/bots/bot-model-relay-state'
import { RelayAgentGlyph } from './bot-model-relay-picker'
import {
  activeCooldown,
  relayEffortText,
  relayReasonText,
  relaySlotModelText,
  remainingLabel,
  type SlotView
} from './bot-model-relay-view'

const SLOT_BUTTON_BASE_CLASS =
  'flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60'

const SLOT_BUTTON_CLASS = `${SLOT_BUTTON_BASE_CLASS} hover:bg-accent`

type Props = {
  slots: readonly SlotView[]
  /** Active slot highlighted in the panel, or null when the Home Chat is on a temporary override. */
  activeSlot: RelaySlot | null
  /** Automatic relay is off: picking a model switches to it, and only the end button edits it. */
  manual: boolean
  halted: BotModelRelayRuntimeState['halted']
  failures: ReadonlyMap<RelaySlot, { reason: RelayFailureReason; detail?: string }>
  cooldowns: NonNullable<BotModelRelayRuntimeState['cooldowns']>
  now: number
  inheritedLabel: string | undefined
  /** Listed names by `agent:model`; a model not listed yet shows its id without the provider. */
  modelLabels: ReadonlyMap<string, string>
  disabled: boolean
  readOnly: boolean
  offline: boolean
  saving: boolean
  pickerSlot: RelaySlot | null
  /** The pending switch question, shown under the model it is about. */
  confirmation: { slot: RelaySlot; content: React.ReactNode } | null
  onOpen: (slot: RelaySlot) => void
  onSwitch: (slot: RelaySlot) => void
}

function slotRoleShort(t: ReturnType<typeof useTranslate>, slot: RelaySlot): string {
  if (slot === 1) {
    return t('bots.modelRelay.rolePrimaryShort', 'Primary')
  }
  return slot === 2
    ? t('bots.modelRelay.roleBackupShort', 'Backup')
    : t('bots.modelRelay.roleFallbackShort', 'Fallback')
}

function RelayRowBadge({
  slot,
  isActive,
  halted,
  failure,
  cooldown,
  now,
  disabled,
  onSwitch
}: {
  slot: SlotView
  isActive: boolean
  halted: boolean
  failure: { reason: RelayFailureReason; detail?: string } | undefined
  cooldown: RelayCooldown | undefined
  now: number
  disabled: boolean
  onSwitch: (slot: RelaySlot) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (isActive) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-status-success">
        <span className="size-1.5 rounded-full bg-current" aria-hidden />
        {t('bots.modelRelay.activeNow', 'Active')}
      </span>
    )
  }
  if (failure) {
    const title = [relayReasonText(t, failure.reason), failure.detail].filter(Boolean).join(' · ')
    return (
      <span className="max-w-24 shrink-0 truncate text-xs text-destructive" title={title}>
        {relayReasonText(t, failure.reason)}
      </span>
    )
  }
  const actionLabel = halted
    ? t('bots.modelRelay.useThisSlot', 'Use this slot')
    : slot.slot === 1
      ? t('bots.modelRelay.switchBack', 'Back to Model 1')
      : t('bots.modelRelay.makeActive', 'Set active')
  if (cooldown) {
    const cooldownBadge = (
      <span
        className="inline-flex shrink-0 items-center gap-1 text-xs text-status-warning-text"
        title={t('bots.modelRelay.coolingTitle', '{{reason}} · cooling down ({{time}} left)', {
          reason: relayReasonText(t, cooldown.reason),
          time: remainingLabel(cooldown.until - now)
        })}
      >
        <Clock aria-hidden className="size-3" />
        {t('bots.modelRelay.cooling', 'Cooling down')}
      </span>
    )
    if (!slot.configured) {
      return cooldownBadge
    }
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5">
        {cooldownBadge}
        <Button
          type="button"
          variant="ghost-muted"
          size="xs"
          data-model-relay-switch={slot.slot}
          className="shrink-0"
          disabled={disabled}
          onClick={() => onSwitch(slot.slot)}
        >
          {actionLabel}
        </Button>
      </span>
    )
  }
  if (!slot.configured) {
    return (
      <span className="shrink-0 text-xs text-muted-foreground">
        {halted ? '' : t('bots.modelRelay.unset', 'Not set')}
      </span>
    )
  }
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="xs"
      data-model-relay-switch={slot.slot}
      className="shrink-0"
      disabled={disabled}
      onClick={() => onSwitch(slot.slot)}
    >
      {actionLabel}
    </Button>
  )
}

function BotModelRelayRow({
  slot,
  activeSlot,
  manual,
  halted,
  failure,
  cooldown,
  now,
  inheritedLabel,
  modelLabels,
  disabled,
  readOnly,
  offline,
  saving,
  pickerSlot,
  confirmation,
  onOpen,
  onSwitch
}: {
  slot: SlotView
  activeSlot: RelaySlot | null
  manual: boolean
  halted: boolean
  failure: { reason: RelayFailureReason; detail?: string } | undefined
  cooldown: RelayCooldown | undefined
  now: number
  inheritedLabel: string | undefined
  modelLabels: ReadonlyMap<string, string>
  disabled: boolean
  readOnly: boolean
  offline: boolean
  saving: boolean
  pickerSlot: RelaySlot | null
  confirmation: React.ReactNode | null
  onOpen: (slot: RelaySlot) => void
  onSwitch: (slot: RelaySlot) => void
}): React.JSX.Element {
  const t = useTranslate()
  const isActive = slot.slot === activeSlot && !halted
  const modelText = relaySlotModelText(t, slot, inheritedLabel, modelLabels)
  const title = `${structuredAgentLabel(slot.agent)} · ${slot.launch?.model ?? modelText}`
  const effortText = relayEffortText(slot.launch?.options?.effort)
  const canEdit = !disabled && !readOnly && !offline
  const slotName = t('bots.modelRelay.slotLabel', 'Model {{slot}}', { slot: slot.slot })
  const picksModel = manual && slot.configured && !isActive
  const canHoverRow = !isActive && canEdit && !saving
  const editLabel = t('bots.modelRelay.editSlot', 'Edit {{slot}}: {{title}}', {
    slot: slotName,
    title
  })
  const rowState = canHoverRow ? 'interactive' : isActive ? 'active' : 'static'
  const pickAriaLabel = picksModel
    ? t('bots.modelRelay.switchSlot', 'Switch to {{slot}}: {{title}}', { slot: slotName, title })
    : editLabel
  return (
    <div className="flex flex-col">
      <div
        data-model-relay-row={rowState}
        className={cn(
          'group/relay-row flex flex-col gap-0.5 rounded-md border border-transparent px-1 py-1 transition-colors',
          isActive && 'bg-muted/50',
          canHoverRow && 'hover:border-model-relay-row-hover-border hover:bg-model-relay-row-hover'
        )}
      >
        <div className="flex min-h-6 items-center justify-between gap-2">
          <button
            type="button"
            tabIndex={-1}
            disabled={!picksModel || !canEdit}
            onClick={() => onSwitch(slot.slot)}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1 text-left text-xs text-muted-foreground enabled:cursor-pointer enabled:hover:text-foreground',
              canHoverRow && 'enabled:group-hover/relay-row:text-foreground'
            )}
          >
            {slotName}
            <b className="text-2xs font-medium text-muted-foreground/70">
              {slotRoleShort(t, slot.slot)}
            </b>
          </button>
          <RelayRowBadge
            slot={slot}
            isActive={isActive}
            halted={halted}
            failure={failure}
            cooldown={cooldown}
            now={now}
            disabled={!canEdit}
            onSwitch={onSwitch}
          />
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label={pickAriaLabel}
            {...(picksModel
              ? { 'data-model-relay-pick': slot.slot }
              : {
                  'data-model-relay-edit': slot.slot,
                  'aria-haspopup': 'dialog' as const,
                  'aria-expanded': pickerSlot === slot.slot
                })}
            title={slot.configured ? title : t('bots.modelRelay.unset', 'Not set')}
            disabled={!canEdit || saving}
            onClick={() => (picksModel ? onSwitch(slot.slot) : onOpen(slot.slot))}
            className={cn(
              canHoverRow ? SLOT_BUTTON_BASE_CLASS : SLOT_BUTTON_CLASS,
              canHoverRow && 'cursor-pointer',
              'min-w-0 flex-1 text-[13px]'
            )}
          >
            {slot.configured ? (
              <>
                <RelayAgentGlyph agent={slot.agent} className="size-4 shrink-0" />
                <span className="line-clamp-2 min-w-0 flex-1 break-words">{modelText}</span>
              </>
            ) : (
              <>
                <Plus aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  {t('bots.modelRelay.addBackupModel', 'Add backup model')}
                </span>
              </>
            )}
          </button>
          <button
            type="button"
            aria-label={editLabel}
            title={editLabel}
            aria-haspopup="dialog"
            aria-expanded={pickerSlot === slot.slot}
            {...(picksModel ? { 'data-model-relay-edit': slot.slot } : {})}
            disabled={!canEdit || saving}
            onClick={() => onOpen(slot.slot)}
            className={cn(SLOT_BUTTON_CLASS, 'shrink-0 text-xs text-muted-foreground')}
          >
            {slot.configured ? effortText : null}
            <ChevronDown aria-hidden className="size-3 shrink-0" />
          </button>
        </div>
      </div>
      {confirmation}
    </div>
  )
}

export function BotModelRelayRows(props: Props): React.JSX.Element {
  const halted = props.halted !== undefined
  return (
    <>
      {props.slots.map((slot) => (
        <BotModelRelayRow
          key={slot.slot}
          slot={slot}
          activeSlot={props.activeSlot}
          manual={props.manual}
          halted={halted}
          failure={halted ? props.failures.get(slot.slot) : undefined}
          cooldown={activeCooldown(props.cooldowns, slot.slot, props.now)}
          now={props.now}
          inheritedLabel={props.inheritedLabel}
          modelLabels={props.modelLabels}
          disabled={props.disabled}
          readOnly={props.readOnly}
          offline={props.offline}
          saving={props.saving}
          pickerSlot={props.pickerSlot}
          confirmation={props.confirmation?.slot === slot.slot ? props.confirmation.content : null}
          onOpen={props.onOpen}
          onSwitch={props.onSwitch}
        />
      ))}
    </>
  )
}
