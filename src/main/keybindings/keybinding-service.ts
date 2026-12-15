import {
  getKeybindingPlatform,
  LEGACY_TAB_SWITCH_BINDINGS
} from '../../shared/keybindings/definitions'
import type {
  KeybindingActionId,
  KeybindingFileSnapshot,
  KeybindingOverrides,
  SearchShortcutChoice,
  SearchShortcutChoiceResult
} from '../../shared/keybindings/types'
import {
  getLegacyProfileSearchDefaults,
  planSearchShortcutOptInForSnapshot,
  searchShortcutOptInIsEffective,
  type SearchShortcutPluginOwner
} from '../../shared/keybindings/search-shortcut-opt-in'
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
  /** The profile's in-memory choice: what the next save and a restart carry, even after an indeterminate write. */
  readSearchShortcutChoice?: () => SearchShortcutChoice | null
  persistSearchShortcutChoice?: (choice: SearchShortcutChoice) => Promise<void>
  getSearchShortcutPluginOwners?: () => readonly SearchShortcutPluginOwner[]
}

const NO_UNAVAILABLE_ACTIONS: readonly KeybindingActionId[] = []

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
  private readonly legacyTabSwitchDefaults: boolean
  private readonly legacySearchDefaults: boolean
  private readonly readSearchShortcutChoice: () => SearchShortcutChoice | null
  private readonly persistSearchShortcutChoice?: (choice: SearchShortcutChoice) => Promise<void>
  private readonly getSearchShortcutPluginOwners: () => readonly SearchShortcutPluginOwner[]
  private searchShortcutChoice: SearchShortcutChoice | null
  private searchShortcutSaveUnconfirmed = false
  private searchShortcutWrite: Promise<unknown> = Promise.resolve()
  private defaultOverrides: KeybindingOverrides
  private readonly getUnavailableActionIds: KeybindingServiceOptions['getUnavailableActionIds']
  private fallbackOverrides: KeybindingOverrides = {}
  private snapshot: KeybindingFileSnapshot | null = null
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
    this.legacyTabSwitchDefaults = options.legacyTabSwitchDefaults === true
    this.legacySearchDefaults = options.legacySearchDefaults === true
    this.readSearchShortcutChoice = options.readSearchShortcutChoice ?? (() => null)
    this.persistSearchShortcutChoice = options.persistSearchShortcutChoice
    this.getSearchShortcutPluginOwners = options.getSearchShortcutPluginOwners ?? (() => [])
    this.searchShortcutChoice = this.legacySearchDefaults ? this.readSearchShortcutChoice() : null
    this.defaultOverrides = this.buildDefaultOverrides()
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
    return this.publish(
      readKeybindingFile(
        this.configPath,
        this.platform,
        this.defaultOverrides,
        this.fallbackOverrides,
        this.readOptions()
      )
    )
  }

  /** Dispatch view: unavailable actions are unbound; the snapshot keeps them for Settings. */
  getOverrides(): KeybindingOverrides {
    const overrides = this.getSnapshot().overrides
    const unavailable = this.getUnavailableActionIds?.() ?? NO_UNAVAILABLE_ACTIONS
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
    // The write persisted the fallback choices, so the returned snapshot must not still flag them.
    this.fallbackOverrides = {}
    return this.publish(snapshot)
  }

  /** Switches this profile's Search/clear defaults; the shared keybindings file is never written. */
  setSearchShortcutChoice(choice: SearchShortcutChoice): Promise<SearchShortcutChoiceResult> {
    const write = this.searchShortcutWrite.then(() => this.applySearchShortcutChoice(choice))
    this.searchShortcutWrite = write.catch(() => undefined)
    return write
  }

  private async applySearchShortcutChoice(
    choice: SearchShortcutChoice
  ): Promise<SearchShortcutChoiceResult> {
    if (!this.legacySearchDefaults || !this.persistSearchShortcutChoice) {
      return { snapshot: this.getSnapshot(), outcome: 'refused' }
    }
    if (choice === 'accepted' && this.searchShortcutChoice !== 'accepted') {
      // Fresh read and live plugin owners: either may have claimed Mod+K since the UI rendered.
      const fresh = this.reload()
      const offer = planSearchShortcutOptInForSnapshot(fresh, this.getSearchShortcutPluginOwners())
      if (offer.kind !== 'eligible') {
        return { snapshot: fresh, outcome: 'refused' }
      }
    }
    let failed = false
    // A failed save may have left the choice only in memory, so a repeat must save again before claiming success.
    if (choice !== this.searchShortcutChoice || this.searchShortcutSaveUnconfirmed) {
      try {
        await this.persistSearchShortcutChoice(choice)
        this.searchShortcutSaveUnconfirmed = false
      } catch (error) {
        failed = true
        console.error('Failed to save Search shortcut choice:', error)
      }
    }
    // Follow the store, not the attempt: an indeterminate failure keeps the new value in memory.
    this.searchShortcutChoice = this.readSearchShortcutChoice()
    this.defaultOverrides = this.buildDefaultOverrides()
    const snapshot = this.reload()
    if (this.searchShortcutChoice !== choice) {
      return { snapshot, outcome: 'unchanged' }
    }
    if (failed) {
      // Possibly committed; the UI must not claim the shortcut works, only point to Settings.
      this.searchShortcutSaveUnconfirmed = true
      return { snapshot, outcome: 'unconfirmed' }
    }
    // Action and plugin edits aren't serialized behind the save, so judge the live result, not the preflight.
    const superseded =
      choice === 'accepted' &&
      !searchShortcutOptInIsEffective(
        planSearchShortcutOptInForSnapshot(snapshot, this.getSearchShortcutPluginOwners())
      )
    return { snapshot, outcome: superseded ? 'superseded' : 'applied' }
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

  private readOptions(): KeybindingReadOptions {
    return { floatingWorkspaceShortcutsActive: this.getFloatingWorkspaceShortcutsActive() }
  }

  private publish(snapshot: KeybindingFileSnapshot): KeybindingFileSnapshot {
    lastPublishedGeneration += 1
    this.snapshot = { ...this.withSearchShortcut(snapshot), generation: lastPublishedGeneration }
    return this.snapshot
  }

  private buildDefaultOverrides(): KeybindingOverrides {
    return {
      ...(this.legacyTabSwitchDefaults ? LEGACY_TAB_SWITCH_BINDINGS : {}),
      ...(this.legacySearchDefaults
        ? getLegacyProfileSearchDefaults(this.platform, this.searchShortcutChoice)
        : {})
    }
  }

  private withSearchShortcut(snapshot: KeybindingFileSnapshot): KeybindingFileSnapshot {
    if (!this.legacySearchDefaults || !this.persistSearchShortcutChoice) {
      return snapshot
    }
    // Failed legacy import keeps choices in memory only, so the file isn't the whole explicit state.
    const fileError = Object.keys(this.fallbackOverrides).length > 0
    return {
      ...snapshot,
      searchShortcut: {
        choice: this.searchShortcutChoice,
        ...(fileError ? { fileError: true as const } : {})
      }
    }
  }
}
