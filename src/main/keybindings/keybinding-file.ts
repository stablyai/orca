import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { writeCanonicalOpenCodePluginAtomically } from '../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import {
  findKeybindingConflicts,
  formatKeybindingWriteConflict
} from '../../shared/keybindings/formatting'
import { getKeybindingPlatform, isKeybindingActionId } from '../../shared/keybindings/definitions'
import {
  getKeybindingResetBindings,
  keybindingConflictBlocksSave,
  omitRivalKeybindingOverrides,
  resolveKeybindingOverrides,
  resolveStoredKeybindingOverrides
} from '../../shared/keybindings/profile-defaults'
import { fileEditorBindingError } from '#shared/keybindings/normalization'
import { keybindingFileDiagnostic } from '../../shared/keybindings/keybinding-diagnostic-copy'
import type {
  KeybindingActionId,
  KeybindingFileDiagnostic,
  KeybindingFileSnapshot,
  KeybindingOverrides
} from '../../shared/keybindings/types'
import { inactiveFloatingWorkspaceActionIds } from '../../shared/settings/floating-workspace-cohort'
import {
  createEmptyDocument,
  FILE_VERSION,
  isJsonObject,
  normalizeWriteBindingValue,
  parseBindingSection,
  parsePlatformOverrides,
  readJsonDocument,
  removeConflictingOverrides,
  serializeJsonDocument,
  type JsonObject
} from './keybinding-file-parser'

export function getUserKeybindingsPath(homePath: string): string {
  return join(homePath, '.orca', 'keybindings.json')
}

export type KeybindingReadOptions = {
  /** Absent = inactive: the floating actions stay inert until main says otherwise. */
  floatingWorkspaceShortcutsActive?: boolean
  /** Actions Settings hides: their stored chords stay in the map but never count as conflicts. */
  hiddenActionIds?: readonly KeybindingActionId[]
  /** Switched-off actions: their chords take no key, but only an action already holding such a chord may save it. */
  unavailableActionIds?: readonly KeybindingActionId[]
}

function conflictIgnoredActionIds(options: KeybindingReadOptions): readonly KeybindingActionId[] {
  return [
    ...inactiveFloatingWorkspaceActionIds(options.floatingWorkspaceShortcutsActive === true),
    ...(options.hiddenActionIds ?? [])
  ]
}

export function readKeybindingFile(
  path: string,
  platform: NodeJS.Platform = process.platform,
  defaultOverrides: KeybindingOverrides = {},
  fallbackOverrides: KeybindingOverrides = {},
  options: KeybindingReadOptions = {}
): KeybindingFileSnapshot {
  const keybindingPlatform = getKeybindingPlatform(platform)
  const diagnostics: KeybindingFileDiagnostic[] = []
  const floatingWorkspaceShortcutsActive = options.floatingWorkspaceShortcutsActive === true
  const ignoredActionIds = inactiveFloatingWorkspaceActionIds(floatingWorkspaceShortcutsActive)
  const readResult = readJsonDocument(path)
  if (!readResult.document) {
    return {
      path,
      platform: keybindingPlatform,
      exists: readResult.exists,
      defaultOverrides,
      floatingWorkspaceShortcutsActive,
      overrides: resolveStoredKeybindingOverrides(
        platform,
        fallbackOverrides,
        defaultOverrides,
        ignoredActionIds,
        options.unavailableActionIds
      ),
      commonOverrides: {},
      platformOverrides: {},
      diagnostics: [
        keybindingFileDiagnostic(
          { severity: 'error' },
          'readFailed',
          { reason: readResult.error ?? 'unknown error' },
          readResult.errorCode
        )
      ]
    }
  }

  const document = readResult.document
  const commonOverrides =
    document.keybindings === undefined
      ? parseBindingSection(document, 'root', diagnostics, { skipRootKeys: true })
      : parseBindingSection(document.keybindings, 'keybindings', diagnostics)
  const platformOverrides = parsePlatformOverrides(document, diagnostics)
  const mergedOverrides = {
    ...fallbackOverrides,
    ...commonOverrides,
    ...platformOverrides[keybindingPlatform]
  }
  const readIgnoredActionIds = [
    ...conflictIgnoredActionIds(options),
    ...(options.unavailableActionIds ?? [])
  ]
  const overrides = removeConflictingOverrides(
    keybindingPlatform,
    resolveStoredKeybindingOverrides(
      platform,
      omitRivalKeybindingOverrides(platform, mergedOverrides, diagnostics, readIgnoredActionIds),
      defaultOverrides,
      ignoredActionIds,
      options.unavailableActionIds
    ),
    diagnostics,
    readIgnoredActionIds
  )

  return {
    path,
    platform: keybindingPlatform,
    exists: readResult.exists,
    floatingWorkspaceShortcutsActive,
    overrides,
    defaultOverrides,
    commonOverrides,
    platformOverrides,
    diagnostics
  }
}

export function ensureKeybindingFile(path: string): void {
  if (existsSync(path)) {
    return
  }
  writeCanonicalOpenCodePluginAtomically(path, serializeJsonDocument(createEmptyDocument()), 1)
}

export function migrateLegacyKeybindings(
  path: string,
  platform: NodeJS.Platform,
  legacyOverrides: KeybindingOverrides | undefined,
  options: KeybindingReadOptions = {}
): void {
  if (!legacyOverrides || Object.keys(legacyOverrides).length === 0) {
    return
  }
  const { document, exists } = readJsonDocument(path)
  if (!document) {
    throw new Error('Could not read keybindings file.')
  }
  const current = readKeybindingFile(path, platform, {}, {}, options)
  if (
    exists &&
    (!isJsonObject(document.migrations) ||
      document.migrations.legacySettings !== 'pending' ||
      current.diagnostics.length > 0 ||
      Object.keys(current.commonOverrides).length > 0 ||
      Object.values(current.platformOverrides).some((bindings) => Object.keys(bindings).length > 0))
  ) {
    return
  }
  writeActivePlatformSection(
    path,
    platform,
    current.commonOverrides,
    (activePlatform) => {
      Object.assign(activePlatform, legacyOverrides)
    },
    {},
    {},
    options
  )
}

// Migration and Settings writes must use the same document assembly.
function writeActivePlatformSection(
  path: string,
  platform: NodeJS.Platform,
  fallbackCommonOverrides: KeybindingOverrides,
  mutateActivePlatform: (activePlatform: JsonObject) => void,
  defaultOverrides: KeybindingOverrides = {},
  fallbackOverrides: KeybindingOverrides = {},
  options: KeybindingReadOptions = {}
): KeybindingFileSnapshot {
  const keybindingPlatform = getKeybindingPlatform(platform)
  const readResult = readJsonDocument(path)
  if (!readResult.document) {
    // Never overwrite an unreadable user-owned file; callers surface or retry the error.
    throw new Error(readResult.error ?? 'Could not read keybindings file.')
  }
  const document = { ...readResult.document }
  const common = isJsonObject(document.keybindings)
    ? { ...document.keybindings }
    : { ...fallbackCommonOverrides }
  for (const rootKey of Object.keys(document)) {
    if (isKeybindingActionId(rootKey)) {
      delete document[rootKey]
    }
  }
  const platforms = isJsonObject(document.platforms) ? { ...document.platforms } : {}
  const activePlatform = isJsonObject(platforms[keybindingPlatform])
    ? { ...(platforms[keybindingPlatform] as JsonObject) }
    : {}
  mutateActivePlatform(activePlatform)
  document.migrations = {
    ...(isJsonObject(document.migrations) ? document.migrations : {}),
    legacySettings: 'done'
  }

  document.version = FILE_VERSION
  document.keybindings = common
  document.platforms = {
    ...platforms,
    darwin: isJsonObject(platforms.darwin) ? platforms.darwin : {},
    linux: isJsonObject(platforms.linux) ? platforms.linux : {},
    win32: isJsonObject(platforms.win32) ? platforms.win32 : {},
    [keybindingPlatform]: activePlatform
  }
  writeCanonicalOpenCodePluginAtomically(path, serializeJsonDocument(document), 1)
  return readKeybindingFile(path, platform, defaultOverrides, fallbackOverrides, options)
}

export function writeKeybindingOverride(
  path: string,
  platform: NodeJS.Platform,
  actionId: string,
  bindings: unknown,
  defaultOverrides: KeybindingOverrides = {},
  fallbackOverrides: KeybindingOverrides = {},
  options: KeybindingReadOptions = {}
): KeybindingFileSnapshot {
  if (!isKeybindingActionId(actionId)) {
    throw new Error(`Unknown keybinding action "${actionId}".`)
  }
  const keybindingPlatform = getKeybindingPlatform(platform)
  const ignoredActionIds = conflictIgnoredActionIds(options)
  const currentSnapshot = readKeybindingFile(path, platform, {}, {}, options)
  const normalizedBindings =
    bindings === null
      ? getKeybindingResetBindings(actionId, platform, currentSnapshot.commonOverrides)
      : normalizeWriteBindingValue(actionId, bindings)
  if (normalizedBindings) {
    const failure = fileEditorBindingError(actionId, normalizedBindings, platform)
    if (failure) {
      throw new Error(failure.error)
    }
  }
  const candidateOverrides = {
    ...fallbackOverrides,
    ...currentSnapshot.commonOverrides,
    ...currentSnapshot.platformOverrides[keybindingPlatform]
  }
  if (normalizedBindings === null) {
    const common = currentSnapshot.commonOverrides[actionId]
    if (common) {
      candidateOverrides[actionId] = common
    } else {
      delete candidateOverrides[actionId]
    }
  } else {
    candidateOverrides[actionId] = normalizedBindings
  }
  const blockingConflict = findKeybindingConflicts(
    keybindingPlatform,
    resolveKeybindingOverrides(platform, candidateOverrides, defaultOverrides, ignoredActionIds),
    { includeMainProcessInterception: true, includeWorkspaceCapture: true, ignoredActionIds }
  ).find((conflict) =>
    keybindingConflictBlocksSave(
      conflict,
      actionId,
      platform,
      currentSnapshot.overrides,
      options.unavailableActionIds
    )
  )
  if (blockingConflict) {
    throw new Error(formatKeybindingWriteConflict(blockingConflict, actionId, keybindingPlatform))
  }

  return writeActivePlatformSection(
    path,
    platform,
    currentSnapshot.commonOverrides,
    (activePlatform) => {
      for (const [fallbackAction, fallbackBindings] of Object.entries(fallbackOverrides)) {
        if (
          !Object.hasOwn(currentSnapshot.commonOverrides, fallbackAction) &&
          !Object.hasOwn(activePlatform, fallbackAction)
        ) {
          activePlatform[fallbackAction] = fallbackBindings
        }
      }
      if (normalizedBindings === null) {
        // Reset only the platform mask; common bindings may be intentional on other OSes.
        delete activePlatform[actionId]
      } else {
        activePlatform[actionId] = normalizedBindings
      }
    },
    defaultOverrides,
    {},
    options
  )
}
