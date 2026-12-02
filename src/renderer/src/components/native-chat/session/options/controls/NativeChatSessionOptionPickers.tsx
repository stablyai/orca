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
import { useNativeChatViewGuard } from '../../../pane/ownership/native-chat-view-memory'

export type NativeChatSessionOptionPickersProps = {
  surface: SessionOptionsSurface | null
  snapshot: SessionOptionDescriptor[]
  isWorking: boolean
  pickerRequest?: NativeChatOptionPickerRequest | null
  /** Where focus lands after a visit that changed something; see `useNativeChatPickerFocusReturn`. */
  focusComposer?: () => void
  /** Present on structured chats that can switch harnesses in place. */
  harnessSwitch?: NativeChatHarnessSwitchControl | null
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
  const { model, options, pendingIds, demandModelCatalog, harnessSwitch } = props
  const canOpen =
    Boolean(harnessSwitch) ||
    [model, ...options].some(
      (descriptor) =>
        descriptor.settable &&
        !pendingIds.has(descriptor.id) &&
        (!props.isWorking || descriptor.transport === 'agent-session')
    )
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
=======
  const tooltipLabel = knownModel
    ? effortChoice
      ? t('components.native-chat.composer.modelAndEffortValue', '{{model}} · {{effort}}', {
          model: modelLabel,
          effort: nativeChatSessionChoiceLabel(effortChoice, say, 'effort')
        })
      : modelLabel
    : effort
      ? t('components.native-chat.composer.modelAndEffort', 'Model and effort')
      : modelLabel
  const modelName = knownModel ? pillAccessibleName(modelTitle, tooltipLabel, t) : tooltipLabel
>>>>>>> 73c454f1078 (Polish the QwenWork chat ent