import type { SubagentDetailPresentationMode } from '@/lib/agent-session/navigation/native-chat-open-subagent'

export const MIN_BESIDE_CONTAINER_WIDTH_PX = 860
export const MIN_MAIN_CHAT_WIDTH_PX = 420
export const MIN_SUBAGENT_BESIDE_WIDTH_PX = 340
export const MAX_SUBAGENT_BESIDE_WIDTH_PX = 760
const MAX_SUBAGENT_BESIDE_WIDTH_RATIO = 0.55
export const DEFAULT_SUBAGENT_BESIDE_WIDTH_PX = 420
export const SUBAGENT_BESIDE_WIDTH_STORAGE_KEY = 'orca.nativeChat.subagentBesideWidthPx'

const KEYBOARD_STEP_PX = 16
const KEYBOARD_LARGE_STEP_PX = 64

type SubagentBesideWidthBounds = {
  minWidthPx: number
  maxWidthPx: number
}

type StorageReader = {
  getItem: (key: string) => string | null
}

type StorageWriter = {
  setItem: (key: string, value: string) => void
}

/** Whether a chat pane is wide enough to render the subagent detail beside the conversation. */
export function canShowSubagentBeside(containerWidthPx: number | null | undefined): boolean {
  return (
    typeof containerWidthPx === 'number' &&
    Number.isFinite(containerWidthPx) &&
    containerWidthPx >= MIN_BESIDE_CONTAINER_WIDTH_PX
  )
}

/** Resolve sheet vs beside presentation: narrow panes always fall back to the sheet. */
export function resolveSubagentDetailPresentation({
  preferredMode,
  sessionOverrideMode,
  containerWidthPx
}: {
  preferredMode: SubagentDetailPresentationMode
  sessionOverrideMode: SubagentDetailPresentationMode | null
  containerWidthPx: number | null | undefined
}): SubagentDetailPresentationMode {
  if (!canShowSubagentBeside(containerWidthPx)) {
    return 'sheet'
  }
  const desired = sessionOverrideMode ?? preferredMode
  return desired === 'beside' ? 'beside' : 'sheet'
}

/** Hydrate a stored preference value safely; missing or invalid values default to `'sheet'`. */
export function parseSubagentDetailPresentationPreference(
  value: unknown
): SubagentDetailPresentationMode {
  if (value === true || value === 'beside') {
    return 'beside'
  }
  return 'sheet'
}

/** Compute clamped min/max width bounds for the right-hand subagent pane at a container width. */
export function computeSubagentBesideWidthBounds(
  containerWidthPx: number
): SubagentBesideWidthBounds {
  if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) {
    return {
      minWidthPx: MIN_SUBAGENT_BESIDE_WIDTH_PX,
      maxWidthPx: MIN_SUBAGENT_BESIDE_WIDTH_PX
    }
  }
  const availableForBeside = Math.max(0, Math.floor(containerWidthPx - MIN_MAIN_CHAT_WIDTH_PX))
  const ratioCap = Math.floor(containerWidthPx * MAX_SUBAGENT_BESIDE_WIDTH_RATIO)
  const rawMax = Math.min(MAX_SUBAGENT_BESIDE_WIDTH_PX, availableForBeside, ratioCap)
  const maxWidthPx = Math.max(MIN_SUBAGENT_BESIDE_WIDTH_PX, rawMax)
  const safeMax = Math.min(Math.floor(containerWidthPx), maxWidthPx)
  const safeMin = Math.min(MIN_SUBAGENT_BESIDE_WIDTH_PX, safeMax)
  return { minWidthPx: safeMin, maxWidthPx: safeMax }
}

/** Clamp a desired subagent beside-pane width to the container's safe bounds. */
export function clampSubagentBesideWidthPx(
  desiredWidthPx: number,
  containerWidthPx: number
): number {
  const bounds = computeSubagentBesideWidthBounds(containerWidthPx)
  const candidate = Number.isFinite(desiredWidthPx)
    ? Math.round(desiredWidthPx)
    : DEFAULT_SUBAGENT_BESIDE_WIDTH_PX
  return Math.min(bounds.maxWidthPx, Math.max(bounds.minWidthPx, candidate))
}

/** Compute next beside-pane width during a pointer drag on its left divider. */
export function resizeSubagentBesideWidthPx({
  startWidthPx,
  startClientX,
  currentClientX,
  containerWidthPx
}: {
  startWidthPx: number
  startClientX: number
  currentClientX: number
  containerWidthPx: number
}): number {
  const deltaPx = startClientX - currentClientX
  return clampSubagentBesideWidthPx(startWidthPx + deltaPx, containerWidthPx)
}

/** Compute next beside-pane width for a keyboard key on the left divider, or null if unhandled. */
export function keyboardResizeSubagentBesideWidthPx({
  currentWidthPx,
  key,
  shiftKey,
  containerWidthPx
}: {
  currentWidthPx: number
  key: string
  shiftKey: boolean
  containerWidthPx: number
}): number | null {
  const bounds = computeSubagentBesideWidthBounds(containerWidthPx)
  const step = shiftKey ? KEYBOARD_LARGE_STEP_PX : KEYBOARD_STEP_PX
  const current = clampSubagentBesideWidthPx(currentWidthPx, containerWidthPx)
  if (key === 'ArrowLeft') {
    return clampSubagentBesideWidthPx(current + step, containerWidthPx)
  }
  if (key === 'ArrowRight') {
    return clampSubagentBesideWidthPx(current - step, containerWidthPx)
  }
  if (key === 'Home') {
    return bounds.minWidthPx
  }
  if (key === 'End') {
    return bounds.maxWidthPx
  }
  return null
}

/** Validate a persisted beside-pane width value, clamping valid numbers and falling back safely. */
export function parseSubagentBesideWidthPx(value: unknown): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value)
        : Number.NaN
  if (!Number.isFinite(numeric)) {
    return DEFAULT_SUBAGENT_BESIDE_WIDTH_PX
  }
  return Math.min(
    MAX_SUBAGENT_BESIDE_WIDTH_PX,
    Math.max(MIN_SUBAGENT_BESIDE_WIDTH_PX, Math.round(numeric))
  )
}

export function readSubagentBesideWidthPx(storage: StorageReader | null | undefined): number {
  if (!storage) {
    return DEFAULT_SUBAGENT_BESIDE_WIDTH_PX
  }
  try {
    return parseSubagentBesideWidthPx(storage.getItem(SUBAGENT_BESIDE_WIDTH_STORAGE_KEY))
  } catch {
    return DEFAULT_SUBAGENT_BESIDE_WIDTH_PX
  }
}

export function writeSubagentBesideWidthPx(
  storage: StorageWriter | null | undefined,
  widthPx: number
): void {
  if (!storage) {
    return
  }
  const normalized = parseSubagentBesideWidthPx(widthPx)
  try {
    storage.setItem(SUBAGENT_BESIDE_WIDTH_STORAGE_KEY, String(normalized))
  } catch {
    // Ignore storage quota or restricted-environment errors.
  }
}
