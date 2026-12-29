import type { StructuredAgentSessionOptionWriteOptions } from '../../../../../../src/shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import { setBoundedScopeCacheEntry } from '../../../../../../src/shared/native-chat/input/composer/native-chat-scope-cache'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import {
  chosenEffort,
  displayedEffortLevel,
  effortSliderLevels,
  effortWithLevel,
  effortWithUltracode,
  isUltracodeEffort,
  ULTRACODE_EFFORT
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-effort-levels'
import type { NativeChatSessionOptionSay } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-labels'
import type { resolvePickerLists } from './MobileNativeChatHarnessSwitchSection'

type ApplyOption = (
  descriptor: SessionOptionDescriptor,
  value: SessionOptionValue,
  options?: StructuredAgentSessionOptionWriteOptions
) => Promise<boolean>

// Collapsing an empty composer unmounts the picker between toggles.
const priorEffortByChatAndModel = new Map<string, { level: string | undefined }>()

async function writeEffort(
  apply: ApplyOption,
  effort: SessionOptionDescriptor,
  next: SessionOptionValue
): Promise<boolean> {
  let confirmed: Promise<boolean> | undefined
  const applied = await apply(effort, next, {
    onIssued: (result) => {
      confirmed = result.then((outcome) => outcome.kind === 'accepted')
    }
  })
  return confirmed ?? applied
}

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
  const { currentValue, choices, offeredChoices, inheritedValue } = effort.kind
  const effortLevels = effortSliderLevels(offeredChoices ?? choices)
  const { stops, ultracode, ultracodeKeepsLevel } = effortLevels
  if (!ultracode || (!ultracodeKeepsLevel && !stops.some((stop) => stop.value === 'xhigh'))) {
    return unchanged
  }

  const enabled = isUltracodeEffort(currentValue)
  const levels: SessionOptionDescriptor = {
    ...effort,
    kind: {
      ...effort.kind,
      choices: stops,
      currentValue: enabled
        ? displayedEffortLevel(stops, currentValue, inheritedValue)
        : currentValue
    }
  }
  const toggle: SessionOptionDescriptor = {
    ...effort,
    id: ULTRACODE_EFFORT,
    label: say('ultracode'),
    kind: { type: 'boolean', currentValue: enabled }
  }
  const applyOption: ApplyOption = async (descriptor, value) => {
    if (descriptor !== toggle && descriptor !== levels) {
      return apply(descriptor, value)
    }
    if (ultracodeKeepsLevel) {
      // The value carries the level, so there is none to remember.
      const kept =
        descriptor === levels
          ? effortWithLevel(effortLevels, currentValue, String(value))
          : effortWithUltracode(effortLevels, chosenEffort(effort), value === true)
      return kept === undefined ? false : apply(effort, kept)
    }
    const modelId =
      model?.kind.type === 'select'
        ? (model.kind.currentValue ?? model.kind.controlsModelId)
        : undefined
    const key = scopeKey && modelId ? JSON.stringify([scopeKey, modelId]) : null
    const previous = key ? priorEffortByChatAndModel.get(key) : undefined
    const next =
      descriptor === levels
        ? value
        : effortWithUltracode(effortLevels, currentValue, value === true, previous?.level)
    if (next === undefined) {
      return false
    }
    if (!key) {
      return apply(effort, next)
    }
    // Startup allows a second pick before the first settles. Only the latest pick owns this entry.
    const enabling = next === ULTRACODE_EFFORT
    const entry = { level: enabling ? currentValue : previous?.level }
    setBoundedScopeCacheEntry(priorEffortByChatAndModel, key, entry)
    let accepted = false
    try {
      accepted = await writeEffort(apply, effort, next)
      return accepted
    } finally {
      if (priorEffortByChatAndModel.get(key) === entry) {
        if (!accepted && previous) {
          priorEffortByChatAndModel.set(key, previous)
        } else if (!accepted || !enabling) {
          priorEffortByChatAndModel.delete(key)
        }
      }
    }
  }
  return {
    homeRows: homeRows.flatMap((row) => (row === effort ? [levels, toggle] : [row])),
    activeDescriptor: activeDescriptor === effort ? levels : activeDescriptor,
    applyOption
  }
}
