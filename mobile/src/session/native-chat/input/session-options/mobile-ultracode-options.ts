import { setBoundedScopeCacheEntry } from '../../../../../../src/shared/native-chat/input/composer/native-chat-scope-cache'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import {
  displayedEffortLevel,
  effortLevelUnderUltracode,
  effortSliderLevels,
  ULTRACODE_EFFORT
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-effort-levels'
import type { NativeChatSessionOptionSay } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-labels'
import type { resolvePickerLists } from './MobileNativeChatHarnessSwitchSection'

type ApplyOption = (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void

// Collapsing an empty composer unmounts the picker between toggles.
const priorEffortByChatAndModel = new Map<string, string | undefined>()

/** Both the switch and the level list write to the original effort option. */
export function mobileUltracodeOptions(
  picker: ReturnType<typeof resolvePickerLists>,
  open: boolean,
  scopeKey: string | null | undefined,
  say: NativeChatSessionOptionSay,
  apply: ApplyOption
) {
  const { homeRows, activeDescriptor, model } = picker
  const unchanged = { homeRows, activeDescriptor, applyOption: apply }
  if (!open || (picker.selectedAgent && picker.selectedAgent !== 'claude')) {
    return unchanged
  }
  const effort = homeRows.find((row) => row.id === 'effort')
  if (effort?.transport !== 'agent-session' || effort.action || effort.kind.type !== 'select') {
    return unchanged
  }
  const { currentValue, choices, offeredChoices } = effort.kind
  const { stops, ultracode } = effortSliderLevels(offeredChoices ?? choices)
  if (!ultracode || !stops.some((stop) => stop.value === 'xhigh')) {
    return unchanged
  }

  const enabled = currentValue === ULTRACODE_EFFORT
  const levels: SessionOptionDescriptor = {
    ...effort,
    kind: {
      ...effort.kind,
      choices: stops,
      currentValue: enabled ? displayedEffortLevel(stops, currentValue) : currentValue
    }
  }
  const toggle: SessionOptionDescriptor = {
    ...effort,
    id: ULTRACODE_EFFORT,
    label: say('ultracode'),
    kind: { type: 'boolean', currentValue: enabled }
  }
  const applyOption: ApplyOption = (descriptor, value) => {
    if (descriptor !== toggle && descriptor !== levels) {
      apply(descriptor, value)
      return
    }
    const modelId =
      model?.kind.type === 'select'
        ? (model.kind.currentValue ?? model.kind.controlsModelId)
        : undefined
    const key = scopeKey && modelId ? JSON.stringify([scopeKey, modelId]) : null
    if (descriptor === toggle && value) {
      if (key) {
        setBoundedScopeCacheEntry(priorEffortByChatAndModel, key, currentValue)
      }
      apply(effort, ULTRACODE_EFFORT)
      return
    }
    const next =
      descriptor === levels
        ? value
        : effortLevelUnderUltracode(stops, key ? priorEffortByChatAndModel.get(key) : undefined)
    if (key) {
      priorEffortByChatAndModel.delete(key)
    }
    if (next !== undefined) {
      apply(effort, next)
    }
  }
  return {
    homeRows: homeRows.flatMap((row) => (row === effort ? [levels, toggle] : [row])),
    activeDescriptor: activeDescriptor === effort ? levels : activeDescriptor,
    applyOption
  }
}
