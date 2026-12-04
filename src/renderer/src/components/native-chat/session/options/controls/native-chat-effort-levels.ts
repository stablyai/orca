import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { TEXT_ACTION_DEFAULT_MODEL } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-text-action'
import { orderEffortLevels } from '../../../../../../../shared/agent-session/options/view/effort-level-order'

/** A workflow mode stored as an effort value; it is a toggle beside the levels, not a stop. */
export const ULTRACODE_EFFORT = 'ultracode'

/** Effort set by a recipe's own Arguments: a state to show, never a level to pick. */
export const ARGUMENTS_EFFORT = 'arguments'

/** The slider's stops weakest first, with the agent's own default leading, and the Ultracode mode apart. */
export function effortSliderLevels(choices: readonly SessionOptionSelectChoice[]): {
  stops: SessionOptionSelectChoice[]
  ultracode: SessionOptionSelectChoice | undefined
} {
  const ordered = orderEffortLevels(
    choices.filter(
      (choice) => choice.value !== ULTRACODE_EFFORT && choice.value !== ARGUMENTS_EFFORT
    )
  )
  const isDefault = (choice: SessionOptionSelectChoice): boolean =>
    choice.value.toLowerCase() === 'default'
  return {
    stops: [...ordered.filter(isDefault), ...ordered.filter((choice) => !isDefault(choice))],
    ultracode: choices.find((choice) => choice.value === ULTRACODE_EFFORT)
  }
}

/** The level Ultracode returns to when turned off: the last one picked, else the one it runs at. */
export function effortLevelUnderUltracode(
  stops: readonly SessionOptionSelectChoice[],
  remembered: string | undefined
): string | undefined {
  const has = (value: string | undefined): value is string =>
    value !== undefined && stops.some((stop) => stop.value === value)
  if (has(remembered)) {
    return remembered
  }
  return has('xhigh') ? 'xhigh' : stops[0]?.value
}

/** Drops the agent-default level for a live session that has no way to reset to it. */
export function liveSessionEffortRows<T extends SessionOptionDescriptor>(
  rows: readonly T[],
  live: { levelDefaultResettable: boolean } | undefined
): readonly T[] {
  if (!live || live.levelDefaultResettable) {
    return rows
  }
  return rows.map((row) =>
    row.category === 'thought_level' && row.kind.type === 'select'
      ? {
          ...row,
          kind: {
            ...row.kind,
            choices: row.kind.choices.filter(
              (choice) =>
                choice.value !== TEXT_ACTION_DEFAULT_MODEL &&
                choice.value.toLowerCase() !== 'default'
            )
          }
        }
      : row
  )
}
