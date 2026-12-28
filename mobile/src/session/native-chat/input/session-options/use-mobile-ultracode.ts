import { useRef } from 'react'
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

/** Both the switch and the level list write to the original effort option. */
export function useMobileUltracode(
  picker: ReturnType<typeof resolvePickerLists>,
  open: boolean,
  scopeKey: string | null | undefined,
  say: NativeChatSessionOptionSay,
  apply: ApplyOption
) {
  const previous = useRef<{ scopeKey?: string | null; model?: string; level?: string } | null>(null)
  const { homeRows, activeDescriptor, model } = picker
  const unchanged = { homeRows, activeDescriptor, applyOption: apply }
  if (!open || (picker.selectedAgent && picker.selectedAgent !== 'claude')) {
    return unchanged
  }
  const effort = homeRows.find((row) => row.id === 'effort')
  if (effort?.transport !== 'agent-session' || effort.action || effort.kind.type !== 'select') {
    return unchanged
  }
  const { currentValue, choices } = effort.kind
  const { stops, ultracode } = effortSliderLevels(choices)
  // A saved Ultracode value can still be listed on a model without its backing level.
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
    if (descriptor !== toggle) {
      apply(descriptor === levels ? effort : descriptor, value)
      return
    }
    const modelId = model?.kind.type === 'select' ? model.kind.currentValue : undefined
    if (value) {
      previous.current = { scopeKey, model: modelId, level: currentValue }
      apply(effort, ULTRACODE_EFFORT)
      return
    }
    const saved = previous.current
    const remembered =
      saved && saved.scopeKey === scopeKey && saved.model === modelId ? saved.level : undefined
    const next = effortLevelUnderUltracode(stops, remembered)
    if (next) {
      apply(effort, next)
    }
  }
  return {
    homeRows: homeRows.flatMap((row) => (row === effort ? [levels, toggle] : [row])),
    activeDescriptor: activeDescriptor === effort ? levels : activeDescriptor,
    applyOption
  }
}
