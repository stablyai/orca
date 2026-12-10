import { isDeepStrictEqual } from 'node:util'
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
  private readonly defaultOverrides: KeybindingOverrides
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

  /** Returns null when the file still matches what was published, as after Orca's own writes. */
  reloadIfChanged(): KeybindingFileSnapshot | null {
    const next = this.readFile()
    const current = this.snapshot
    if (current && isDeepStrictEqual({ ...next, generation: current.generation }, current)) {
      return null
    }
    return this.publish(next)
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

  /** An unreadable file (often a save mid-edit) keeps the published bindings and adds only its error. */
  private readFile(): KeybindingFileSnapshot {
    const next = readKeybindingFile(
      this.configPath,
      this.platform,
      this.defaultOverrides,
      this.fallbackOverrides,
      this.readOptions()
    )
    const current = this.snapshot
    if (!current || !next.diagnostics.some((diagnostic) => diagnostic.code === 'readFailed')) {
      return next
    }
    const active = next.floatingWorkspaceShortcutsActive === true
    return {
      ...current,
      overrides: omitInactiveFloatingWorkspaceOverrides(current.overrides, active),
      floatingWorkspaceShortcutsActive: active,
      diagnostics: next.diagnostics
    }
  }

  private readOptions(): KeybindingReadOptions {
    return { floatingWorkspaceShortcutsActive: this.getFloatingWorkspaceShortcutsActive() }
  }

  private publish(snapshot: KeybindingFileSnapshot): KeybindingFileSnapshot {
    lastPublishedGeneration += 1
    this.snapshot = { ...snapshot, generation: lastPublishedGeneration }
    return this.snapshot
  }
}
