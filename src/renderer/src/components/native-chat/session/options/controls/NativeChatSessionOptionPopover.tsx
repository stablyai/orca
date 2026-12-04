import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  sessionOptionDispatchUnconfirmed,
  type SessionOptionDescriptor,
  type SessionOptionsCliUpdate,
  type SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  nativeChatModelPillLabel,
  nativeChatOptionValuesLabel,
  nativeChatOptionsPillTitle,
  nativeChatSessionOptionActionLabel,
  nativeChatSessionChoiceLabel,
  nativeChatSessionChoiceShortLabel,
  selectedNativeChatChoice,
  nativeChatSessionOptionDisabledReason
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import type { NativeChatOptionPickerRequest } from './native-chat-option-picker-request'
import { runSessionOptionSurfaceCall } from './native-chat-session-option-surface-call'
import { NativeChatModelCombobox } from './NativeChatModelCombobox'
import { useNativeChatPickerFocusReturn } from '../../../composer/focus/native-chat-picker-focus-return'
import { NativeChatSessionOptionRows } from './NativeChatSessionOptionRows'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import { NativeChatSessionOptionPickerTrigger } from './NativeChatSessionOptionPickerTrigger'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { NativeChatHarnessSwitcherPopover } from './NativeChatHarnessSwitcherPopover'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { NativeChatModelPresets } from './NativeChatModelPresets'
import { useNativeChatModelShortcuts } from './use-native-chat-model-shortcuts'
import {
  currentNativeChatModelPreset,
  useNativeChatModelPresets,
  type ModelPresetSlot,
  type NativeChatModelPreset
} from './native-chat-model-presets'

// Keep visible value text inside the accessible name for voice control (WCAG 2.5.3).
function pillAccessibleName(title: string, value: string, t: Translate = translate): string {
  return value === title
    ? title
    : t('components.native-chat.composer.pillAccessibleName', '{{value0}} {{value1}}', {
        value0: title,
        value1: value
      })
}

export function NativeChatSessionOptionPopover(props: {
  presetScope?: string
  onApplyPreset: (preset: NativeChatModelPreset) => Promise<void>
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
  harnessSwitch?: NativeChatHarnessSwitchControl | null
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { model, options, pendingIds, demandModelCatalog } = props
  const { presets, save } = useNativeChatModelPresets(props.presetScope)
  const currentPreset = currentNativeChatModelPreset([model, ...options])
  const [applyingPreset, setApplyingPreset] = useState(false)
  const applyingRef = useRef(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  // Until released, the pill and picker stay as they were before switching: no agent icon or tabs.
  const harnessSwitch = isAgentSessionProviderSwitchReleased() ? props.harnessSwitch : null
  const canOpen =
    !applyingPreset &&
    (Boolean(harnessSwitch) ||
      [model, ...options].some(
        (descriptor) =>
          descriptor.settable &&
          !pendingIds.has(descriptor.id) &&
          (!props.isWorking || descriptor.transport === 'agent-session')
      ))
  // Why here: this unmounts with the pill, so a picker that went away comes back closed.
  const [open, setOpen] = useState(Boolean(props.defaultOpen))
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
  const applyPreset = (slot: ModelPresetSlot): void => {
    if (
      !canOpen ||
      harnessSwitch?.switching ||
      harnessSwitch?.pendingSwitch ||
      applyingRef.current ||
      pendingIds.size > 0
    ) {
      return
    }
    const preset = presets[slot - 1]
    if (!preset) {
      toast.info(
        t(
          'components.native-chat.modelPresets.unconfiguredSlot',
          'Preset {{slot}} has no model assigned',
          { slot }
        )
      )
      return
    }
    focusReturn.notePick()
    setOpen(false)
    runSessionOptionSurfaceCall(
      true,
      (pending) => {
        applyingRef.current = Boolean(pending)
        setApplyingPreset(Boolean(pending))
      },
      () => props.onApplyPreset(preset)
    )
  }
  useNativeChatModelShortcuts({
    enabled: Boolean(props.presetScope),
    rootRef,
    contentRef,
    open: () => {
      if (canOpen) {
        setOpen(true)
      }
    },
    apply: applyPreset
  })
  const modelTitle = t('components.native-chat.composer.model', 'Model')
  const liveModelLabel = nativeChatModelPillLabel(model, say)
  const effort = options.find((option) => option.id === 'effort')
  const effortChoice =
    effort && effort.valueSource !== 'unknown' ? selectedNativeChatChoice(effort) : null
  const knownModel = model.valueSource !== 'unknown' && selectedNativeChatChoice(model)
  const pendingSwitch = harnessSwitch?.pendingSwitch ?? null
  const shownAgent = harnessSwitch ? harnessSwitch.selectedAgent : null
  const shownAgentLabel = shownAgent ? structuredAgentLabel(shownAgent) : null
  const modelLabel = pendingSwitch
    ? (pendingSwitch.model ?? shownAgentLabel ?? liveModelLabel)
    : liveModelLabel
  const liveOptionsLabel = nativeChatOptionValuesLabel(options, say)
  const optionsLabel = pendingSwitch
    ? pendingSwitch.effort
      ? nativeChatSessionChoiceShortLabel(
          { value: pendingSwitch.effort, label: pendingSwitch.effort },
          say,
          'effort'
        )
      : ''
    : liveOptionsLabel
  const baseTooltipLabel = pendingSwitch
    ? [modelLabel, shownAgentLabel !== modelLabel ? shownAgentLabel : null, optionsLabel || null]
        .filter(Boolean)
        .join(' · ')
    : knownModel
      ? [
          modelLabel,
          shownAgentLabel && shownAgentLabel !== modelLabel ? shownAgentLabel : null,
          effortChoice ? nativeChatSessionChoiceLabel(effortChoice, say, 'effort') : null
        ]
          .filter(Boolean)
          .join(' · ')
      : (shownAgentLabel ?? t('components.native-chat.composer.modelAndEffort', 'Model and effort'))
  const pendingSwitchHint = pendingSwitch
    ? t(
        'components.native-chat.harnessSwitch.pendingNextTurn',
        'Switches to {{agent}} for your next message',
        { agent: structuredAgentLabel(pendingSwitch.agent) }
      )
    : null
  const modelName =
    knownModel || pendingSwitch
      ? pillAccessibleName(modelTitle, baseTooltipLabel, t)
      : baseTooltipLabel
  const optionsTitle = nativeChatOptionsPillTitle(options, say)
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
    focusReturn.notePick()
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

  return (
    <div ref={rootRef}>
      <Popover open={open} onOpenChange={(next) => setOpen(next && canOpen)}>
        <NativeChatSessionOptionPickerTrigger
          agentIcon={shownAgent}
          agentLabel={shownAgentLabel}
          modelLabel={modelLabel}
          optionsLabel={optionsLabel}
          tooltipLabel={baseTooltipLabel}
          pendingSwitchHint={pendingSwitchHint}
          accessibleName={
            optionsLabel && !pendingSwitch
              ? `${modelName}, ${pillAccessibleName(optionsTitle, optionsLabel, t)}`
              : modelName
          }
          disabled={!canOpen}
          disabledReason={harnessSwitch ? null : (modelReason ?? optionsReason)}
          dispatched={
            !pendingSwitch &&
            (sessionOptionDispatchUnconfirmed(model) ||
              options.some(sessionOptionDispatchUnconfirmed))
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
          ref={contentRef}
          // Why end: the pill's label changes under an open picker; only its right edge stays put.
          align="end"
          side="top"
          collisionPadding={8}
          className={
            harnessSwitch
              ? 'flex w-[min(26rem,var(--radix-popover-content-available-width))] max-w-(--radix-popover-content-available-width) flex-col'
              : 'flex w-96 max-w-(--radix-popover-content-available-width) flex-col'
          }
          onOpenAutoFocus={(event) => {
            const content = event.currentTarget
            const optionId = requestedOptionId
            setRequestedOptionId(null)
            if (!(content instanceof HTMLElement)) {
              return
            }
            if (optionId) {
              const row = content.querySelector(`[data-option-id="${CSS.escape(optionId)}"]`)
              const control =
                row?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ??
                row?.querySelector<HTMLElement>('button:not(:disabled)')
              if (control) {
                event.preventDefault()
                control.focus()
                return
              }
            }
            if (harnessSwitch) {
              const search = content.querySelector<HTMLElement>('[cmdk-input]')
              if (search) {
                event.preventDefault()
                search.focus({ preventScroll: true })
              }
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
          {harnessSwitch ? (
            open ? (
              <NativeChatHarnessSwitcherPopover
                harnessSwitch={harnessSwitch}
                model={model}
                modelReason={modelReason}
                options={options}
                pendingIds={pendingIds}
                cliUpdate={props.cliUpdate}
                onSetOption={set}
                onAction={act}
                onClose={() => setOpen(false)}
                onNotePick={focusReturn.notePick}
              />
            ) : null
          ) : (
            <>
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
            </>
          )}
          {props.presetScope ? (
            <NativeChatModelPresets
              presets={presets}
              currentPreset={currentPreset}
              busy={applyingPreset || pendingIds.size > 0 || !canOpen}
              onApply={applyPreset}
              onSave={(slot) => {
                if (currentPreset && !save(slot, currentPreset)) {
                  toast.error(
                    t(
                      'components.native-chat.modelPresets.saveFailed',
                      'Could not save model preset'
                    )
                  )
                }
              }}
              onClear={(slot) => {
                if (!save(slot, null)) {
                  toast.error(
                    t(
                      'components.native-chat.modelPresets.saveFailed',
                      'Could not save model preset'
                    )
                  )
                }
              }}
            />
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  )
}
