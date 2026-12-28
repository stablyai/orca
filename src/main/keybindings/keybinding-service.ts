import {
  getKeybindingPlatform,
  getLegacySearchBindings,
  LEGACY_TAB_SWITCH_BINDINGS
} from '../../shared/keybindings/definitions'
import type {
  KeybindingActionId,
  KeybindingFileSnapshot,
  KeybindingOverrides
} from '../../shared/keybindings/types'
import {
  ensureKeybindingFile,
  getUserKeybindingsPath,
  migrateLegacyKeybindings,
  readKeybindingFile,
  writeKeybindingOverride,
  type KeybindingReadOptions
} from './keybinding-file'
import {
  inactiveFloatingWorkspaceActionIds,
  omitInactiveFloatingWorkspaceOverrides
} from '../../shared/settings/floating-workspace-cohort'
import { resolveKeybindingOverrides } from '../../shared/keybindings/profile-defaults'
import { maskUnavailableKeybindingOverrides } from '../../shared/keybindings/keybinding-feature-gates'

export type KeybindingServiceOptions = {
  homePath: string
  platform?: NodeJS.Platform
  getLegacyOverrides?: () => KeybindingOverrides | undefined
  legacyTabSwitchDefaults?: boolean
  legacySearchDefaults?: boolean
  /** Read on every publish; absent = the floating actions stay inert. */
  getFloatingWorkspaceShortcutsActive?: () => boolean
  /** Gated actions ship unbound, so unbinding their overrides is enough to stop dispatch. */
  getUnavailableActionIds?: () => readonly KeybindingActionId[]
  /** Read on every file read and write; rows Settings hides must not block recording their chord. */
  getHiddenActionIds?: () => readonly KeybindingActionId[]
}

const NO_ACTIONS: readonly KeybindingActionId[] = []

function sameActionIds(
  left: readonly KeybindingActionId[],
  right: readonly KeybindingActionId[]
): boolean {
  return left.length === right.length && left.every((actionId, index) => actionId === right[index])
}

// Process-wide so a replaced service can never publish a generation a renderer already passed.
let lastPublishedGeneration = 0

export class KeybindingService {
  private readonly configPath: string
  private readonly platform: NodeJS.Platform
  private readonly defaultOverrides: KeybindingOverrides
  private readonly getUnavailableActionIds: KeybindingServiceOptions['getUnavailableActionIds']
  private readonly getHiddenActionIds: KeybindingServiceOptions['getHiddenActionIds']
  private fallbackOverrides: KeybindingOverrides = {}
  private snapshot: KeybindingFileSnapshot | null = null
  private windowUnavailableActionIds: readonly KeybindingActionId[] | null = null
  private publishedInactiveActionIds: readonly KeybindingActionId[] = NO_ACTIONS
  private dispatchView: {
    overrides: KeybindingOverrides
    unavailable: readonly KeybindingActionId[]
    dispatchable: KeybindingOverrides
  } | null = null
  private readonly getFloatingWorkspaceShortcutsActive: () => boolean

  constructor(options: KeybindingServiceOptions) {
    this.configPath = getUserKeybindingsPath(options.homePath)
    this.platform = options.platform ?? process.platform
    this.getFloatingWorkspaceShortcutsActive =
      options.getFloatingWorkspaceShortcutsActive ?? (() => false)
    this.getUnavailableActionIds = options.getUnavailableActionIds
    this.getHiddenActionIds = options.getHiddenActionIds
    this.defaultOverrides = {
      ...(options.legacyTabSwitchDefaults ? LEGACY_TAB_SWITCH_BINDINGS : {}),
      ...(options.legacySearchDefaults ? getLegacySearchBindings(this.platform) : {})
    }
    const legacyOverrides = options.getLegacyOverrides?.()
    try {
      migrateLegacyKeybindings(this.configPath, this.platform, legacyOverrides, this.readOptions())
    } catch (error) {
      this.fallbackOverrides = { ...legacyOverrides }
      console.error('Failed to import legacy keybindings:', error)
    }
  }

  getPath(): string {
    return this.configPath
  }

  getSnapshot(): KeybindingFileSnapshot {
    if (!this.snapshot) {
      return this.reload()
    }
    return this.snapshot
  }

  reload(): KeybindingFileSnapshot {
    return this.publish(this.readFile())
  }

  /** Null when the published map already fits the hidden and switched-off actions, or the file is unreadable and the last good map stays. */
  reloadForInactiveActions(): KeybindingFileSnapshot | null {
    if (
      !this.snapshot ||
      sameActionIds(this.publishedInactiveActionIds, this.inactiveActionIds())
    ) {
      return null
    }
    const next = this.readFile()
    return next.diagnostics.some(({ code }) => code === 'readFailed') ? null : this.publish(next)
  }

  /** The window's active-workspace list: main cannot see a paired server's disabled agents itself. */
  getWindowUnavailableActionIds(): readonly KeybindingActionId[] | null {
    return this.windowUnavailableActionIds
  }

  /** Stores the window's unavailable actions (null restores the local fallback); republishes only on change. */
  setWindowUnavailableActionIds(
    actionIds: readonly KeybindingActionId[] | null
  ): KeybindingFileSnapshot | null {
    const next = actionIds === null ? null : [...new Set(actionIds)]
    const current = this.windowUnavailableActionIds
    if (next === null ? current === null : current !== null && sameActionIds(current, next)) {
      return null
    }
    this.windowUnavailableActionIds = next
    return this.reloadForInactiveActions()
  }

  /** Dispatch view: unavailable actions are unbound; the snapshot keeps them for Settings. */
  getOverrides(): KeybindingOverrides {
    const overrides = this.getSnapshot().overrides
    const unavailable = this.unavailableActionIds()
    const cached = this.dispatchView
    // Why: this runs on every key event; reuse the masked map until the snapshot or the gates change.
    if (cached?.overrides === overrides && sameActionIds(cached.unavailable, unavailable)) {
      return cached.dispatchable
    }
    const dispatchable = maskUnavailableKeybindingOverrides(overrides, unavailable)
    this.dispatchView = { overrides, unavailable: [...unavailable], dispatchable }
    return dispatchable
  }

  ensureFile(): KeybindingFileSnapshot {
    ensureKeybindingFile(this.configPath)
    return this.reload()
  }

  setActionBindings(
    actionId: KeybindingActionId,
    bindings: string[] | null
  ): KeybindingFileSnapshot {
    const snapshot = writeKeybindingOverride(
      this.configPath,
      this.platform,
      actionId,
      bindings,
      this.defaultOverrides,
      this.fallbackOverrides,
      this.readOptions()
    )
    this.fallbackOverrides = {}
    return this.publish(snapshot)
  }

  /** The predicate published with the current map; never reads disk, so matchers can pair it safely. */
  committedFloatingWorkspaceShortcutsActive(): boolean {
    return this.snapshot?.floatingWorkspaceShortcutsActive === true
  }

  /** Fail closed when a reload cannot finish: inert floating actions on the last good map, or on
   *  an in-memory default map when nothing loaded yet. Never touches disk, so it cannot throw. */
  publishInactiveFloatingWorkspaceFallback(): KeybindingFileSnapshot {
    const current = this.snapshot
    if (current) {
      return this.publish({
        ...current,
        overrides: omitInactiveFloatingWorkspaceOverrides(current.overrides, false),
        floatingWorkspaceShortcutsActive: false
      })
    }
    return this.publish({
      path: this.configPath,
      platform: getKeybindingPlatform(this.platform),
      exists: false,
      defaultOverrides: this.defaultOverrides,
      overrides: resolveKeybindingOverrides(
        this.platform,
        this.fallbackOverrides,
        this.defaultOverrides,
        inactiveFloatingWorkspaceActionIds(false)
      ),
      commonOverrides: {},
      platformOverrides: {},
      diagnostics: [],
      floatingWorkspaceShortcutsActive: false
    })
  }

  private readFile(): KeybindingFileSnapshot {
    return readKeybindingFile(
      this.configPath,
      this.platform,
      this.defaultOverrides,
      this.fallbackOverrides,
      this.readOptions()
    )
  }

  private hiddenActionIds(): readonly KeybindingActionId[] {
    return this.getHiddenActionIds?.() ?? NO_ACTIONS
  }

  private unavailableActionIds(): readonly KeybindingActionId[] {
    return this.windowUnavailableActionIds ?? this.getUnavailableActionIds?.() ?? NO_ACTIONS
  }

  private inactiveActionIds(): readonly KeybindingActionId[] {
    return [...this.hiddenActionIds(), ...this.unavailableActionIds()]
  }

  private readOptions(): KeybindingReadOptions {
    return {
      floatingWorkspaceShortcutsActive: this.getFloatingWorkspaceShortcutsActive(),
      hiddenActionIds: this.hiddenActionIds(),
      unavailableActionIds: this.unavailableActionIds()
    }
  }

  private publish(snapshot: KeybindingFileSnapshot): KeybindingFileSnapshot {
    lastPublishedGeneration += 1
    this.publishedInactiveActionIds = this.inactiveActionIds()
    this.snapshot = { ...snapshot, generation: lastPublishedGeneration }
    return this.snapshot
  }
}
