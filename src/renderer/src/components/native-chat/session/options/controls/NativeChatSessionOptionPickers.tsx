import { memo, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { sortNativeChatSessionOptions } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-snapshot'
import {
  sessionOptionDispatchUnconfirmed,
  type SessionOptionDescriptor,
  type SessionOptionsCliUpdate,
  type SessionOptionsSurface,
  type SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  nativeChatModelPillLabel,
  nativeChatOptionValuesLabel,
  nativeChatOptionsPillTitle,
  nativeChatSessionOptionActionLabel,
  nativeChatSessionChoiceLabel,
  selectedNativeChatChoice,
  nativeChatSessionOptionDisabledReason
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import type { NativeChatOptionPickerRequest } from './native-chat-option-picker-request'
import { runSessionOptionSurfaceCall } from './native-chat-session-option-surface-call'
import { NativeChatModelCombobox } from './NativeChatModelCombobox'
import { NativeChatModelPickerTrigger } from './NativeChatModelPickerTrigger'
import {
  NativeChatModelShortcutButtons,
  NativeChatModelShortcutSettings
} from './NativeChatModelShortcuts'
import { useNativeChatModelShortcuts } from './native-chat-model-shortcuts'
import { useNativeChatPickerFocusReturn } from '../../../composer/focus/native-chat-picker-focus-return'
import { NativeChatSessionOptionRows } from './NativeChatSessionOptionRows'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import { useNativeChatViewGuard } from '../../../pane/ownership/native-chat-view-memory'

export type NativeChatSessionOptionPickersProps = {
  surface: SessionOptionsSurface | null
  snapshot: SessionOptionDescriptor[]
  isWorking: boolean
  agent?: string
  pickerRequest?: NativeChatOptionPickerRequest | null
  /** Where focus lands after a visit that changed something; see `useNativeChatPickerFocusReturn`. */
  focusComposer?: () => void
}

/** A descriptor write in flight; its value shows until it settles. */
type PendingPick = { id: string; value?: SessionOptionValue }
const NO_PENDING_PICKS: ReadonlyMap<string, PendingPick> = new Map()

// Show pending picks in place while open; refusal restores the host snapshot.
function withPendingValue(
  descriptor: SessionOptionDescriptor,
  pending: PendingPick | null
): SessionOptionDescriptor {
  if (pending?.id !== descriptor.id) {
    return descriptor
  }
  const { kind } = descriptor
  if (kind.type === 'select' && typeof pending.value === 'string') {
    return {
      ...descriptor,
      valueSource: 'dispatched',
      kind: { ...kind, currentValue: pending.value }
    }
  }
  if (kind.type === 'boolean' && typeof pending.value === 'boolean') {
    return {
      ...descriptor,
      valueSource: 'dispatched',
      kind: { ...kind, currentValue: pending.value }
    }
  }
  return descriptor
}

// Keep visible value text inside the accessible name for voice control (WCAG 2.5.3).
function pillAccessibleName(title: string, value: string, t: Translate = translate): string {
  return value === title
    ? title
    : t('components.native-chat.composer.pillAccessibleName', '{{value0}} {{value1}}', {
        value0: title,
        value1: value
      })
}

function SessionOptionPopover(props: {
  agent?: string
  demandModelCatalog?: () => void
  cliUpdate?: SessionOptionsCliUpdate
  model: SessionOptionDescriptor
  options: readonly SessionOptionDescriptor[]
  isWorking: boolean
  /** Only the descriptor being saved holds its write controls. */
  pendingIds: ReadonlySet<string>
  request: NativeChatOptionPickerRequest | null
  onSet: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
  onAction: (descriptor: SessionOptionDescriptor) => void
  focusComposer?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { model, options, pendingIds, demandModelCatalog } = props
  const canOpen = [model, ...options].some(
    (descriptor) =>
      descriptor.settable &&
      !pendingIds.has(descriptor.id) &&
      (!props.isWorking || descriptor.transport === 'agent-session')
  )
  // Why here: this unmounts with the pill, so a picker that went away comes back closed.
  const [open, setOpen] = useState(false)
  const [seenRequest, setSeenRequest] = useState<NativeChatOptionPickerRequest | null>(null)
  // The option a slash command asked for, focused in place of the search by that opening only.
  const [requestedOptionId, setRequestedOptionId] = useState<string | null>(null)
  if (props.request !== seenRequest) {
    setSeenRequest(props.request)
    if (props.request && canOpen) {
      setOpen(true)
      setRequestedOptionId(props.request.id === model.id ? null : props.request.id)
    }
  }
  const wasOpen = useRef(false)
  useEffect(() => {
    if (open && !wasOpen.current) {
      demandModelCatalog?.()
    }
    wasOpen.current = open
  }, [open, demandModelCatalog])
  const focusReturn = useNativeChatPickerFocusReturn(props.focusComposer)
  const { shortcuts, update } = useNativeChatModelShortcuts(props.agent)
  const modelChoices = model.kind.type === 'select' && !model.action ? model.kind.choices : []
  const currentModelId =
    model.kind.type === 'select' && model.valueSource !== 'unknown'
      ? (model.fallbackModel ?? model.kind.currentValue)
      : undefined
  const canSetModel =
    model.settable &&
    !pendingIds.has(model.id) &&
    (!props.isWorking || model.transport === 'agent-session')
  const modelTitle = t('components.native-chat.composer.model', 'Model')
  const modelLabel = nativeChatModelPillLabel(model, say)
  const effort = options.find((option) => option.id === 'effort')
  const effortChoice =
    effort && effort.valueSource !== 'unknown' ? selectedNativeChatChoice(effort) : null
  const knownModel = model.valueSource !== 'unknown' && selectedNativeChatChoice(model)
  const tooltipLabel = knownModel
    ? effortChoice
      ? t('components.native-chat.composer.modelAndEffortValue', '{{model}} · {{effort}}', {
          model: modelLabel,
          effort: nativeChatSessionChoiceLabel(effortChoice, say, 'effort')
        })
      : modelLabel
    : t('components.native-chat.composer.modelAndEffort', 'Model and effort')
  const modelName = knownModel ? pillAccessibleName(modelTitle, tooltipLabel, t) : tooltipLabel
  const optionsTitle = nativeChatOptionsPillTitle(options, say)
  const optionsLabel = nativeChatOptionValuesLabel(options, say)
  const modelReason = nativeChatSessionOptionDisabledReason(model.disabledReason, say)
  const optionsReason =
    options.length > 0 && options.every((descriptor) => !descriptor.settable)
      ? nativeChatSessionOptionDisabledReason(options[0]?.disabledReason, say)
      : null

  // Different descriptors can save together; hold only a repeat of the same pick.
  const set = (descriptor: SessionOptionDescriptor, value: SessionOptionValue): void => {
    if (pendingIds.has(descriptor.id)) {
      return
    }
    if (open) {
      focusReturn.notePick()
    }
    // Why: effort is the last thing set before typing, so its level closes the picker.
    if (descriptor.id === 'effort') {
      setOpen(false)
    }
    // During a provider fallback, picking the saved model is a real change.
    if (
      descriptor.valueSource === 'unknown' ||
      descriptor.valueSource === 'default' ||
      (descriptor.fallbackModel ?? descriptor.kind.currentValue) !== value
    ) {
      props.onSet(descriptor, value)
    }
  }
  const act = (descriptor: SessionOptionDescriptor): void => {
    if (pendingIds.has(descriptor.id)) {
      return
    }
    // Why: agent-picker opens the TUI, and that picker owns focus.
    if (descriptor.action?.type !== 'agent-picker') {
      focusReturn.notePick()
    }
    setOpen(false)
    props.onAction(descriptor)
  }

  const applyShortcut = (modelId: string): void => {
    if (canSetModel && modelChoices.some((choice) => choice.value === modelId)) {
      set(model, modelId)
      if (open) {
        setOpen(false)
      } else {
        props.focusComposer?.()
      }
    }
  }
  const shortcutProps = {
    shortcuts,
    choices: modelChoices,
    currentModelId,
    canSetModel,
    onApply: applyShortcut
  }

  return (
    <Popover open={open} onOpenChange={(next) => setOpen(next && canOpen)}>
      <NativeChatModelShortcutButtons {...shortcutProps} />
      <NativeChatModelPickerTrigger
        modelLabel={modelLabel}
        optionsLabel={optionsLabel}
        tooltipLabel={tooltipLabel}
        accessibleName={
          optionsLabel
            ? `${modelName}, ${pillAccessibleName(optionsTitle, optionsLabel, t)}`
            : modelName
        }
        disabled={!canOpen}
        disabledReason={modelReason ?? optionsReason}
        dispatched={
          sessionOptionDispatchUnconfirmed(model) || options.some(sessionOptionDispatchUnconfirmed)
        }
        triggerRef={focusReturn.triggerRef}
        // Why: a popover trigger opens on Enter and Space only; a menu also takes ArrowDown.
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && canOpen) {
            event.preventDefault()
            setOpen(true)
          }
        }}
      />
      <PopoverContent
        // Why end: the pill's label changes under an open picker; only its right edge stays put.
        align="end"
        side="top"
        collisionPadding={8}
        className="flex w-96 max-w-(--radix-popover-content-available-width) flex-col"
        onOpenAutoFocus={(event) => {
          const content = event.currentTarget
          const optionId = requestedOptionId
          setRequestedOptionId(null)
          if (!optionId || !(content instanceof HTMLElement)) {
            return
          }
          const row = content.querySelector(`[data-option-id="${CSS.escape(optionId)}"]`)
          const control =
            row?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ??
            row?.querySelector<HTMLElement>('button:not(:disabled)')
          if (control) {
            event.preventDefault()
            control.focus()
          }
        }}
        onInteractOutside={focusReturn.onInteractOutside}
        onCloseAutoFocus={focusReturn.onCloseAutoFocus}
        // Close through a level tooltip’s first Escape; let Radix handle search Escape after IME.
        // Escape from a portaled child (the speed list) closes only that child.
        onKeyDown={(event) => {
          if (
            event.key === 'Escape' &&
            !(event.target instanceof HTMLInputElement) &&
            event.target instanceof Node &&
            event.currentTarget.contains(event.target)
          ) {
            setOpen(false)
          }
        }}
      >
        {model.kind.type === 'select' && !model.action ? (
          <NativeChatModelCombobox
            choices={model.kind.choices}
            currentValue={model.fallbackModel ?? model.kind.currentValue}
            readOnly={!model.settable}
            readOnlyReason={modelReason}
            busy={pendingIds.has(model.id)}
            onSelect={(value) => set(model, value)}
            cliUpdate={props.cliUpdate}
          />
        ) : (
          <NativeChatSessionOptionWriteGroup
            busy={pendingIds.has(model.id)}
            className="flex flex-col p-1"
          >
            {modelReason && !model.settable ? (
              <div className="px-2 py-1 text-xs text-muted-foreground">{modelReason}</div>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={!model.settable}
              className="w-full justify-start"
              onClick={() => act(model)}
            >
              {nativeChatSessionOptionActionLabel(model, say)}
            </Button>
          </NativeChatSessionOptionWriteGroup>
        )}
        <NativeChatSessionOptionRows
          options={options}
          shownReason={model.settable ? null : modelReason}
          pendingIds={pendingIds}
          onSet={set}
          onAction={act}
        />
        {props.agent && model.kind.type === 'select' && !model.action ? (
          <NativeChatModelShortcutSettings key={props.agent} {...shortcutProps} onUpdate={update} />
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

function NativeChatSessionOptionPickersInner({
  surface,
  snapshot,
  isWorking,
  agent,
  pickerRequest,
  focusComposer
}: NativeChatSessionOptionPickersProps): React.JSX.Element | null {
  useUiLanguageRevision()
  // Kept with the chat tab: a view released while a pick is being set returns still showing it pending.
  const [pending, setPending] = useNativeChatViewGuard('session-option-picks', NO_PENDING_PICKS)
  // Consume requests even without a usable picker so composer remounts cannot reopen them.
  useEffect(() => pickerRequest?.consume(), [pickerRequest])
  const reportedModel = snapshot.find((descriptor) => descriptor.category === 'model')
  if (!surface || !reportedModel) {
    return null
  }
  const model = withPendingValue(reportedModel, pending.get(reportedModel.id) ?? null)
  const options = sortNativeChatSessionOptions(snapshot)
    .filter((descriptor) => descriptor.id !== 'interactionMode')
    .map((descriptor) => withPendingValue(descriptor, pending.get(descriptor.id) ?? null))

  const markPending = (id: string) => (pick: PendingPick | null) => {
    setPending((current) => {
      const next = new Map(current)
      if (pick === null) {
        next.delete(id)
      } else {
        next.set(id, pick)
      }
      // Back at the empty default, the kept entry is deleted.
      return next.size === 0 ? NO_PENDING_PICKS : next
    })
  }

  return (
    <div className="flex min-w-0 items-center text-chat-foreground-faint">
      <SessionOptionPopover
        agent={agent}
        demandModelCatalog={surface.demandModelCatalog}
        cliUpdate={surface.cliUpdate}
        model={model}
        options={options}
        isWorking={isWorking}
        pendingIds={new Set(pending.keys())}
        request={pickerRequest ?? null}
        onSet={(descriptor, value) =>
          runSessionOptionSurfaceCall(
            { id: descriptor.id, value },
            markPending(descriptor.id),
            () => surface.setOption(descriptor.id, value)
          )
        }
        onAction={(descriptor) =>
          runSessionOptionSurfaceCall({ id: descriptor.id }, markPending(descriptor.id), () =>
            surface.invokeAction(descriptor.id)
          )
        }
        focusComposer={focusComposer}
      />
    </div>
  )
}

export const NativeChatSessionOptionPickers = memo(NativeChatSessionOptionPickersInner)
