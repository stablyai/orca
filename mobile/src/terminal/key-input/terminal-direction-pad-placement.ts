import {
  persistMirrored,
  readMirroredKeyOrStore,
  readMirroredStorage
} from '../../storage/mirrored-storage-keys'

const DIRECTION_PAD_STORAGE_KEY = 'orca:terminal-direction-pad'

/** Where the floating D-pad sits over the terminal; null `left` means above its toolbar button. */
export type TerminalDirectionPadPlacement = {
  /** From the dock's left edge. */
  left: number | null
  /** Above the toolbar's top edge. */
  bottom: number
  /** A locked pad can't be dragged by its handle. */
  locked: boolean
  /** Whether the floating pad stays open across session switches and restarts. */
  open: boolean
}

export const DEFAULT_DIRECTION_PAD_PLACEMENT: TerminalDirectionPadPlacement = {
  left: null,
  bottom: 10,
  locked: false,
  open: false
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function parseTerminalDirectionPadPlacement(
  raw: string | null
): TerminalDirectionPadPlacement {
  try {
    const value: unknown = JSON.parse(raw ?? 'null')
    if (!value || typeof value !== 'object') {
      return DEFAULT_DIRECTION_PAD_PLACEMENT
    }
    const left = 'left' in value ? value.left : undefined
    const bottom = 'bottom' in value ? value.bottom : undefined
    return {
      left: finite(left) ? left : null,
      bottom: finite(bottom) ? bottom : DEFAULT_DIRECTION_PAD_PLACEMENT.bottom,
      locked: 'locked' in value && value.locked === true,
      open: 'open' in value && value.open === true
    }
  } catch {
    return DEFAULT_DIRECTION_PAD_PLACEMENT
  }
}

export function readCachedTerminalDirectionPadPlacement(): TerminalDirectionPadPlacement | null {
  const raw = readMirroredStorage([DIRECTION_PAD_STORAGE_KEY])[DIRECTION_PAD_STORAGE_KEY]
  return raw === undefined ? null : parseTerminalDirectionPadPlacement(raw)
}

export function loadTerminalDirectionPadPlacement(): Promise<TerminalDirectionPadPlacement> {
  return readMirroredKeyOrStore(DIRECTION_PAD_STORAGE_KEY)
    .then(parseTerminalDirectionPadPlacement)
    .catch(() => DEFAULT_DIRECTION_PAD_PLACEMENT)
}

export function saveTerminalDirectionPadPlacement(
  placement: TerminalDirectionPadPlacement
): Promise<void> {
  return persistMirrored(DIRECTION_PAD_STORAGE_KEY, JSON.stringify(placement))
}
