import type { WindowChromeUIState } from '../../../shared/ui-chrome/window-chrome-ui-state'
import type { FullAppWindowKind } from '../app-window-registry'
import { MIN_HEIGHT, MIN_WIDTH } from '../main-window/main-window-visual-lifecycle'
import type { WindowRect } from '../presentation/window-bounds-validation'

export const PERSISTED_WINDOW_LIST_VERSION = 1

export type SecondaryAppWindowKind = Exclude<FullAppWindowKind, 'main'>

export type MinimumWindowSize = {
  readonly minWidth: number
  readonly minHeight: number
}

export type PersistedWindowDisplay = {
  readonly id: number
  readonly bounds?: WindowRect
  readonly scaleFactor?: number
}

export type PersistedWindowRecord = {
  /** Stable across launches ('main' for the primary window; UUID for secondaries). */
  readonly windowKey: string
  readonly kind: FullAppWindowKind
  readonly bounds: WindowRect | null
  readonly display: PersistedWindowDisplay | null
  readonly maximized?: boolean
  readonly fullScreen?: boolean
  /** Optional parent window key when a secondary nests under another window. */
  readonly parentWindowKey?: string
  /** Opaque JSON-serializable payload owned by higher layers (for example ownership claims). */
  readonly payload?: unknown
  /** Per-window chrome state for secondary windows. */
  readonly ui?: WindowChromeUIState
}

export type PersistedWindowListFile = {
  readonly version: typeof PERSISTED_WINDOW_LIST_VERSION
  readonly windows: PersistedWindowRecord[]
  /** Absent in files of versions that saved a project window's folds without showing them. */
  readonly projectWindowsFold?: true
}

export type PlannedRestoreWindow<Kind extends FullAppWindowKind = FullAppWindowKind> = {
  readonly windowKey: string
  readonly kind: Kind
  readonly bounds: WindowRect | null
  readonly display: PersistedWindowDisplay | null
  readonly maximized: boolean
  readonly fullScreen: boolean
  readonly parentWindowKey?: string
  readonly payload?: unknown
  readonly ui?: WindowChromeUIState
}

export type PlannedPrimaryRestoreWindow = PlannedRestoreWindow<'main'>
export type PlannedSecondaryRestoreWindow = PlannedRestoreWindow<SecondaryAppWindowKind>

export type WindowRestoreFilterResult =
  | {
      readonly restorable: true
      readonly payload?: unknown
      readonly kind?: SecondaryAppWindowKind
    }
  | { readonly restorable: false }

export type WindowRestoreFilter = (record: PersistedWindowRecord) => WindowRestoreFilterResult

export type WindowRestorePlan = {
  readonly primary: PlannedPrimaryRestoreWindow | null
  readonly secondaries: PlannedSecondaryRestoreWindow[]
  readonly prunedKeys: string[]
}

const MINIMUM_SIZE_BY_KIND: Record<FullAppWindowKind, MinimumWindowSize> = {
  main: { minWidth: MIN_WIDTH, minHeight: MIN_HEIGHT },
  project: { minWidth: MIN_WIDTH, minHeight: MIN_HEIGHT },
  bot: { minWidth: 480, minHeight: 360 },
  workspace: { minWidth: 480, minHeight: 360 },
  tab: { minWidth: 400, minHeight: 300 }
}

export function minimumSizeForAppWindowKind(kind: FullAppWindowKind): MinimumWindowSize {
  return MINIMUM_SIZE_BY_KIND[kind]
}
