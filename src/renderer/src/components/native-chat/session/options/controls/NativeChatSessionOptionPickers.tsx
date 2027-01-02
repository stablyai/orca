import { memo, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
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
import { hasNativeChatTurnOptionPick } from '#shared/native-chat/input/session-options/native-chat-turn-option-picks'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import type { NativeChatOptionPickerRequest } from './native-chat-option-picker-request'
import { runSessionOptionSurfaceCall } from './native-chat-session-option-surface-call'
import { steppedEffortLevel } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { useEffortLabel } from './NativeChatEffortLabel'
import { NativeChatModelCombobox } from './NativeChatModelCombobox'
import { useNativeChatPickerFocusReturn } from '../../../composer/focus/native-chat-picker-focus-return'
import { NativeChatSessionOptionRows } from './NativeChatSessionOptionRows'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import {
  NativeChatSessionOptionPickerTrigger,
  NativeChatAppliesAfterTurnNote
} from './NativeChatSessionOptionPickerTrigger'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { NativeChatHarnessSwitcherPopover } from './NativeChatHarnessSwitcherPopover'
import { pendingSwitchWords } from './HarnessPendingSwitchNotice'
import {
  harnessSwitchOptionsLabel,
  sessionOptionTriggerCopy
} from './native-chat-harness-switcher-options'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { useNativeChatViewGuard } from '../../../pane/ownership/native-chat-view-memory'
import { useNativeChatShownChat } from '../../../pane/ownership/use-native-chat-shown-chat'

export type NativeChatSessionOptionPickersProps = {
  stepEffortRef?: React.Ref<(direction: 1 | -1) => boolean>
  surface: SessionOptionsSurface | null
  snapshot: SessionOptionDescriptor[]
  pickerRequest?: NativeChatOptionPickerRequest | null
  /** Where focus lands after a visit that changed something; see `useNativeChatPickerFocusReturn`. */
  focusComposer?: () => void
  /** Present on structured chats that can switch harnesses in place. */
  harnessSwitch?: NativeChatHarnessSwitchControl | null
  /** The chat's agent, whose logo the compact pill shows when no switch picks another. */
  agent?: string
  /** Execution host owning the chat's custom agent catalog. */
  executionHostId?: string
  /** Fixtures only: open the popover on initial mount. */
  defaultOpen?: boolean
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

type SessionOptionPopoverProps = {
  stepEffortRef?: NativeChatSessionOptionPickersProps['stepEffortRef']
  demandModelCatalog?: () => void
  checkCliUpdate?: () => void
  cliUpdate?: SessionOptionsCliUpdate
  model: SessionOptionDescriptor
  options: readonly SessionOptionDescriptor[]
  /** Only the descriptor being saved holds its write controls. */
  pendingIds: ReadonlySet<string>
  request: NativeChatOptionPickerRequest | null
  onSet: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
  onAction: (descriptor: SessionOptionDescriptor) => void
  focusComposer?: () => void
  harnessSwitch?: NativeChatHarnessSwitchControl | null
  agent?: string
  executionHostId?: string
  defaultOpen?: boolean
}

function useEffortShortcut(
  { stepEffortRef, model, pendingIds, onSet }: SessionOptionPopoverProps,
  effort: SessionOptionDescriptor | undefined,
  harnessSwitch: SessionOptionPopoverProps['harnessSwitch'],
  open: boolean
): void {
  useImperativeHandle(stepEffortRef, () => (direction: 1 | -1) => {
    if (
      open ||
      harnessSwitch?.pendingSwitch ||
      harnessSwitch?.queuedSwitch ||
      harnessSwitch?.switching ||
      !effort
    ) {
      return false
    }
    const next = steppedEffortLevel(effort, direction)
    if (next === undefined) {
      return false
    }
    if (next === null || pendingIds.has(effort.id) || pendingIds.has(model.id)) {
      return true
    }
    onSet(effort, next)
    return true
  })
}

function SessionOptionPopover(props: SessionOptionPopoverProps): React.JSX.Element {
  const t = useTranslate()
  const { model, options, pendingIds, demandModelCatalog, checkCliUpdate } = props
  // Until released, the pill and picker stay as they were before switching: no agent icon or tabs.
  const harnessSwitch = isAgentSessionProviderSwitchReleased() ? props.harnessSwitch : null
  const executionHostId =
    props.executionHostId ??
    (props.harnessSwitch?.target ? getRuntimeTargetHostId(props.harnessSwitch.target) : undefined)
  const { revision, statuses } = useHostAgentCatalogRevision(executionHostId)
  const canOpen =
    Boolean(harnessSwitch) ||
    [model, ...options].some((descriptor) => descriptor.settable && !pendingIds.has(descriptor.id))
  const appliesAfterTurn = hasNativeChatTurnOptionPick([model, ...options])
  // Why here: this unmounts with the pill, so a picker that went away comes back closed.
  const [picker, setPicker] = useState({ open: Boolean(props.defaultOpen) })
  const { open } = picker
  const setOpen = (next: boolean) =>
    setPicker((current) => (current.open === next ? current : { open: next }))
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
      // The agent switcher asks for the agent it shows, which a kept pick makes another one.
      if (!harnessSwitch) {
        checkCliUpdate?.()
      }
    }
    wasOpen.current = open
  }, [open, demandModelCatalog, checkCliUpdate, harnessSwitch])
  const focusReturn = useNativeChatPickerFocusReturn(props.focusComposer)
  const modelTitle = t('components.native-chat.composer.model', 'Model')
  const effort = options.find((option) => option.id === 'effort')
  const effortChoice =
    effort && effort.valueSource !== 'unknown' ? selectedNativeChatChoice(effort) : null
  const knownModel = model.valueSource !== 'unknown' && selectedNativeChatChoice(model)
  const pendingSwitch = harnessSwitch?.pendingSwitch ?? null
  const queuedSwitch = harnessSwitch?.queuedSwitch ?? null
  const shownAgent = harnessSwitch?.selectedAgent
  const fallbackAgent = model.valueSource === 'unknown' ? (props.agent ?? null) : null
  const shownAgentLabel = recomputeOn([revision, statuses], () =>
    shownAgent
      ? structuredAgentLabel(shownAgent, executionHostId, statuses)
      : fallbackAgent
        ? executionHostId
          ? structuredAgentLabel(fallbackAgent, executionHostId, statuses)
          : formatAgentTypeLabel(fallbackAgent)
        : null
  )
  const modelLabel =
    harnessSwitch?.targetModelLabel ??
    harnessSwitch?.pickedTargetSelection?.options?.model ??
    (pendingSwitch ? (pendingSwitch.model ?? shownAgentLabel) : null) ??
    nativeChatModelPillLabel(model, say, shownAgentLabel)
  const agentOnly = !knownModel && !pendingSwitch && modelLabel === shownAgentLabel
  const liveOptionsLabel = nativeChatOptionValuesLabel(options, say)
  const optionsLabel = harnessSwitch
    ? harnessSwitchOptionsLabel(pendingSwitch, liveOptionsLabel, say)
    : liveOptionsLabel
  useEffortShortcut(props, effort, harnessSwitch, open)
  const effortLabel = useEffortLabel({
    agent: shownAgent ?? props.agent,
    model,
    modelPending: pendingIds.has(model.id),
    effort,
    pendingSwitch,
    optionsLabel
  })
  const pendingSwitchHint = recomputeOn([revision, statuses], () =>
    harnessSwitch?.hidePendingSwitchNotice
      ? null
      : pendingSwitch
        ? pendingSwitchWords(t, {
            pendingSwitch,
            targetModelLabel: harnessSwitch?.targetModelLabel,
            target: harnessSwitch?.target,
            executionHostId,
            statuses
          })
        : queuedSwitch
          ? t(
              'components.native-chat.harnessSwitch.queuedMessageSwitchesTo',
              'Queued message switches to {{agent}}',
              { agent: structuredAgentLabel(queuedSwitch.agent, executionHostId, statuses) }
            )
          : null
  )
  const { accessibleName, tooltipLabel, ariaDescription } = sessionOptionTriggerCopy(
    Boolean(harnessSwitch),
    agentOnly ? modelTitle : modelLabel,
    optionsLabel,
    shownAgentLabel,
    Boolean(knownModel),
    pendingSwitch,
    pendingSwitchHint,
    effortChoice ? nativeChatSessionChoiceLabel(effortChoice, say, 'effort') : null,
    modelTitle,
    nativeChatOptionsPillTitle(options, say),
    t,
    say
  )
  const modelReason = nativeChatSessionOptionDisabledReason(model.disabledReason, say)
  const optionsReason =
    options.length > 0 && options.every((descriptor) => !descriptor.settable)
      ? nativeChatSessionOptionDisabledReason(options[0]?.disabledReason, say)
      : null

  const set = (descriptor: SessionOptionDescriptor, value: SessionOptionValue): void => {
    if (pendingIds.has(descriptor.id)) {
      return
    }
    focusReturn.notePick()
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
    if (descriptor.action?.type !== 'agent-picker') {
      focusReturn.notePick()
    }
    setOpen(false)
    props.onAction(descriptor)
  }

  return (
    <Popover open={open} onOpenChange={(next) => setOpen(next && canOpen)}>
      <NativeChatSessionOptionPickerTrigger
        effort={effortLabel}
        agentIcon={shownAgent}
        compactAgentIcon={shownAgent ?? props.agent}
        executionHostId={executionHostId}
        modelLabel={modelLabel}
        answeringModel={
          pendingSwitch || harnessSwitch?.pickedTargetSelection || pendingIds.has(model.id)
            ? undefined
            : model.answeringModelLabel
        }
        optionsLabel={optionsLabel}
        tooltipLabel={tooltipLabel}
        pendingSwitchHint={pendingSwitchHint}
        accessibleName={
          agentOnly && !harnessSwitch ? `${accessibleName}, ${modelLabel}` : accessibleName
        }
        ariaDescription={ariaDescription}
        disabled={!canOpen}
        disabledReason={harnessSwitch ? null : (modelReason ?? optionsReason)}
        dispatched={
          !pendingSwitch &&
          (sessionOptionDispatchUnconfirmed(model) ||
            options.some(sessionOptionDispatchUnconfirmed))
        }
        appliesAfterTurn={appliesAfterTurn}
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
        tone="translucent"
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
              row?.querySelector<HTMLElement>('[role="slider"]:not([aria-disabled])') ??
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
          <NativeChatHarnessSwitcherPopover
            harnessSwitch={harnessSwitch}
            model={model}
            options={options}
            pendingIds={pendingIds}
            cliUpdate={props.cliUpdate}
            onActiveCliUpdated={demandModelCatalog}
            onSetOption={set}
            // A slow save may finish after the user closes and reopens the picker.
            onClose={() => setPicker((current) => (current === picker ? { open: false } : current))}
            onNotePick={focusReturn.notePick}
          />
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
        {appliesAfterTurn ? <NativeChatAppliesAfterTurnNote /> : null}
      </PopoverContent>
    </Popover>
  )
}

function NativeChatSessionOptionPickersInner({
  surface,
  snapshot,
  pickerRequest,
  focusComposer,
  ...popover
}: NativeChatSessionOptionPickersProps): React.JSX.Element | null {
  useUiLanguageRevision()
  // Kept with the chat tab: a view released while a pick is being set returns still showing it pending.
  const [pending, setPending] = useNativeChatViewGuard('session-option-picks', NO_PENDING_PICKS)
  const shownChat = useNativeChatShownChat()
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

  const markPending = (id: string) => (pick: PendingPick | null) =>
    setPending((current) => {
      const next = new Map(current)
      if (pick === null) {
        next.delete(id)
      } else {
        next.set(id, pick)
      }
      return next.size === 0 ? NO_PENDING_PICKS : next
    })

  return (
    <div className="flex min-w-0 items-center text-chat-foreground-faint">
      <SessionOptionPopover
        // Another chat in this slot starts with its own closed picker.
        key={shownChat}
        demandModelCatalog={surface.demandModelCatalog}
        checkCliUpdate={surface.checkCliUpdate}
        cliUpdate={surface.cliUpdate}
        model={model}
        options={options}
        pendingIds={new Set(pending.keys())}
        request={pickerRequest ?? null}
        {...popover}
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
