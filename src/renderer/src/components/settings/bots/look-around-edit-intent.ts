import type { Bot } from '../../../../../shared/bot-types'
import {
  botLookAround,
  patchLookAround,
  type BotLookAround,
  type LookAroundPatch
} from '../../../../../shared/bots/bot-look-around'

const FIELDS = ['timezone', 'on', 'weekdaysOnly', 'focus'] as const
export type LookEditIntent = { schedule: number } & Record<(typeof FIELDS)[number], number>
type SavedLookSetting = { savedSchedule?: string; savedTimezone?: string }
type ExpectedLookValue = { value: string; confirmed: boolean }
export type LookEditState = SavedLookSetting & {
  key: string
  latest: LookEditIntent
  pending: number
  write?: Promise<void>
  writeSequence: number
  ownSchedule?: ExpectedLookValue
  ownTimezone?: ExpectedLookValue
}

// A reopened editor shares pending reads and writes with its previous instance.
const pendingEdits = new Map<string, LookEditState>()
let nextEditToken = 0

export function createLookEditState(key: string): LookEditState {
  return {
    key,
    latest: { schedule: 0, timezone: 0, on: 0, weekdaysOnly: 0, focus: 0 },
    pending: 0,
    writeSequence: 0
  }
}

export function lookEditScheduleKey(setting: Pick<BotLookAround, 'every' | 'times'>): string {
  return `${setting.every}:${[...(setting.times ?? [])].sort().join(',')}`
}

export function noteSavedLookSetting(
  state: LookEditState,
  schedule: string,
  timezone: string | undefined
): void {
  if (state.savedSchedule !== schedule) {
    state.savedSchedule = schedule
    if (state.ownSchedule?.value !== schedule) {
      state.latest.schedule = ++nextEditToken
    }
    state.ownSchedule = undefined
  }
  if (state.savedTimezone !== timezone) {
    state.savedTimezone = timezone
    if (!state.ownTimezone || state.ownTimezone.value !== timezone) {
      state.latest.timezone = ++nextEditToken
    }
    state.ownTimezone = undefined
  }
}

export function lookEditPreflightBase(state: LookEditState): SavedLookSetting {
  // The write reply may have confirmed values that the catalog has yet to show.
  return {
    savedSchedule: state.ownSchedule?.confirmed ? state.ownSchedule.value : state.savedSchedule,
    savedTimezone: state.ownTimezone?.confirmed ? state.ownTimezone.value : state.savedTimezone
  }
}

export function revalidateLookEdit(
  state: LookEditState,
  before: SavedLookSetting,
  live: BotLookAround
): void {
  const current = lookEditPreflightBase(state)
  if (
    current.savedSchedule === before.savedSchedule &&
    lookEditScheduleKey(live) !== before.savedSchedule
  ) {
    state.latest.schedule = ++nextEditToken
    state.ownSchedule = undefined
  }
  if (current.savedTimezone === before.savedTimezone && live.timezone !== before.savedTimezone) {
    state.latest.timezone = ++nextEditToken
    state.ownTimezone = undefined
  }
}

export function lookEditState(key: string, local: LookEditState): LookEditState {
  const current = pendingEdits.get(key)
  if (!current) {
    return local.key === key ? local : createLookEditState(key)
  }
  if (local.key === key) {
    current.latest.schedule = Math.max(current.latest.schedule, local.latest.schedule)
    for (const field of FIELDS) {
      current.latest[field] = Math.max(current.latest[field], local.latest[field])
    }
  }
  return current
}

export function stageLookEdit(state: LookEditState, patch: LookAroundPatch): LookEditIntent {
  const token = ++nextEditToken
  if (patch.every !== undefined || patch.times !== undefined) {
    state.latest.schedule = token
  }
  for (const field of FIELDS) {
    if (patch[field] !== undefined) {
      state.latest[field] = token
    }
  }
  return { ...state.latest }
}

export function currentLookEdit(
  state: LookEditState,
  intent: LookEditIntent,
  patch: LookAroundPatch
): LookAroundPatch {
  const { latest } = lookEditState(state.key, state)
  const kept = { ...patch }
  if (intent.schedule !== latest.schedule) {
    delete kept.every
    delete kept.times
  }
  for (const field of FIELDS) {
    if (intent[field] !== latest[field]) {
      delete kept[field]
    }
  }
  return kept
}

export async function withLookEditSave(
  state: LookEditState,
  save: (current: LookEditState) => Promise<void>
): Promise<void> {
  const current = lookEditState(state.key, state)
  current.pending += 1
  pendingEdits.set(current.key, current)
  try {
    await save(current)
  } finally {
    current.pending -= 1
    if (current.pending === 0 && pendingEdits.get(current.key) === current) {
      pendingEdits.delete(current.key)
    }
  }
}

export async function writeLookEdit(
  state: LookEditState,
  before: BotLookAround,
  patch: LookAroundPatch,
  hostTimezone: string | undefined,
  update: (patch: LookAroundPatch) => Promise<Bot | null>
): Promise<void> {
  const next = patchLookAround(before, patch, 0, hostTimezone)
  const schedule =
    patch.every !== undefined || patch.times !== undefined
      ? { value: lookEditScheduleKey(next), confirmed: false }
      : undefined
  const timezone =
    next.timezone !== undefined &&
    (patch.timezone !== undefined || before.timezone !== next.timezone)
      ? { value: next.timezone, confirmed: false }
      : undefined
  if (schedule) {
    state.ownSchedule = schedule
  }
  if (timezone) {
    state.ownTimezone = timezone
  }
  const settled = Promise.withResolvers<void>()
  state.write = settled.promise
  state.writeSequence += 1
  try {
    const bot = await update(patch)
    if (bot) {
      const saved = botLookAround(bot)
      if (schedule) {
        schedule.confirmed = schedule.value === lookEditScheduleKey(saved)
      }
      if (timezone) {
        timezone.confirmed = timezone.value === saved.timezone
      }
    }
  } finally {
    if (schedule && !schedule.confirmed && state.ownSchedule === schedule) {
      state.ownSchedule = undefined
    }
    if (timezone && !timezone.confirmed && state.ownTimezone === timezone) {
      state.ownTimezone = undefined
    }
    state.write = undefined
    settled.resolve()
  }
}
