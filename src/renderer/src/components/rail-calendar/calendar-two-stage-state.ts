export type CalendarDetailStage = 'collapsed' | 'default' | 'expanded'

export type CalendarTwoStageSelection = {
  selectedDate: string
  selectedItemId: string | null
  detailStage: CalendarDetailStage
}

export type ParsedDetailNotes = {
  summary: string
  points: string[]
}

export function createInitialTwoStageState(
  todayKey: string,
  firstItemId: string | null
): CalendarTwoStageSelection {
  return {
    selectedDate: todayKey,
    selectedItemId: firstItemId,
    detailStage: 'default'
  }
}

/**
 * Switching to another day:
 * - from `expanded`: returns to `default` so the month grid becomes visible again.
 * - from `collapsed`: stays `collapsed` so browsing the full-height month grid is uninterrupted.
 * - from `default`: stays `default`.
 */
export function selectDateInTwoStage(
  state: CalendarTwoStageSelection,
  nextDateKey: string,
  firstItemIdOnNextDate: string | null
): CalendarTwoStageSelection {
  const nextStage: CalendarDetailStage =
    state.selectedDate !== nextDateKey && state.detailStage === 'expanded'
      ? 'default'
      : state.detailStage
  return {
    selectedDate: nextDateKey,
    selectedItemId: firstItemIdOnNextDate,
    detailStage: nextStage
  }
}

/** Clicking an item in the right-hand daily list preserves the current stage and swaps details live. */
export function selectItemInTwoStage(
  state: CalendarTwoStageSelection,
  itemId: string
): CalendarTwoStageSelection {
  return {
    ...state,
    selectedItemId: itemId
  }
}

/** Up handle (`^`): collapsed -> default -> expanded. */
export function expandDetailStage(state: CalendarTwoStageSelection): CalendarTwoStageSelection {
  const nextStage: CalendarDetailStage = state.detailStage === 'collapsed' ? 'default' : 'expanded'
  if (nextStage === state.detailStage) {
    return state
  }
  return {
    ...state,
    detailStage: nextStage
  }
}

/** Down handle (`v`): expanded -> default -> collapsed. */
export function collapseDetailStage(state: CalendarTwoStageSelection): CalendarTwoStageSelection {
  const nextStage: CalendarDetailStage = state.detailStage === 'expanded' ? 'default' : 'collapsed'
  if (nextStage === state.detailStage) {
    return state
  }
  return {
    ...state,
    detailStage: nextStage
  }
}

export function resolveActiveSelectedItemId(
  selectedItemId: string | null,
  availableIds: readonly string[]
): string | null {
  if (selectedItemId && availableIds.includes(selectedItemId)) {
    return selectedItemId
  }
  return availableIds[0] ?? null
}

const BULLET_PREFIX = /^(?:[-*•]\s+|\d+[.)、]\s+)/

/** Splits free-form multi-line notes into a lead summary and structured bullet points for stage-2 view. */
export function parseDetailNotes(raw: string): ParsedDetailNotes {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length === 0) {
    return { summary: '', points: [] }
  }
  const summaryLines: string[] = []
  const points: string[] = []
  for (const line of lines) {
    if (BULLET_PREFIX.test(line)) {
      points.push(line.replace(BULLET_PREFIX, '').trim())
    } else if (points.length === 0 && summaryLines.length === 0) {
      summaryLines.push(line)
    } else {
      points.push(line)
    }
  }
  return {
    summary: summaryLines.join(' '),
    points
  }
}
