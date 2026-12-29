import { findKeybindingConflicts } from '../../../../../shared/keybindings/formatting'
import { isKeybindingActionId } from '../../../../../shared/keybindings/definitions'
import {
  keybindingFileDiagnostic,
  KEYBINDING_REASON_COPY
} from '../../../../../shared/keybindings/keybinding-diagnostic-copy'
import { normalizeKeybindingArrayForAction } from '#shared/keybindings/normalization'
import { validateTerminalPasteBindings } from '@/lib/keyboard/terminal-paste-shortcuts'
import { settleKeybindingConflicts } from '../../../../../shared/keybindings/profile-defaults'
import type {
  KeybindingActionId,
  KeybindingFileDiagnostic,
  KeybindingOverrides,
  KeybindingPlatform
} from '../../../../../shared/keybindings/types'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

export type WebKeybindingDocument = {
  version: 1
  keybindings: KeybindingOverrides
  platforms: Partial<Record<KeybindingPlatform, KeybindingOverrides>>
}

export const WEB_KEYBINDING_PLATFORMS: readonly KeybindingPlatform[] = ['darwin', 'linux', 'win32']

export function normalizeWebKeybindingArray(
  actionId: KeybindingActionId,
  bindings: readonly string[],
  platform?: KeybindingPlatform
) {
  return validateTerminalPasteBindings(
    actionId,
    normalizeKeybindingArrayForAction(actionId, bindings, platform),
    true
  )
}

export function normalizeStoredWebOverrides(
  value: unknown,
  section: string,
  diagnostics: KeybindingFileDiagnostic[],
  platform?: KeybindingPlatform
): KeybindingOverrides {
  if (value === undefined) {
    return {}
  }
  if (!isPlainRecord(value)) {
    diagnostics.push(
      keybindingFileDiagnostic({ severity: 'error', section }, 'sectionNotObject', { section })
    )
    return {}
  }

  const overrides: KeybindingOverrides = {}
  for (const [actionId, rawBindings] of Object.entries(value)) {
    if (!isKeybindingActionId(actionId)) {
      diagnostics.push(
        keybindingFileDiagnostic({ severity: 'warning', section, actionId }, 'unknownAction', {
          actionId
        })
      )
      continue
    }
    if (
      !Array.isArray(rawBindings) ||
      !rawBindings.every((binding) => typeof binding === 'string')
    ) {
      diagnostics.push(
        keybindingFileDiagnostic(
          { severity: 'error', section, actionId },
          'shortcutIgnored',
          { actionId, reason: KEYBINDING_REASON_COPY.stringArrayRequired },
          'stringArrayRequired'
        )
      )
      continue
    }
    const normalized = normalizeWebKeybindingArray(actionId, rawBindings, platform)
    if (!Array.isArray(normalized)) {
      diagnostics.push(
        keybindingFileDiagnostic(
          { severity: 'error', section, actionId },
          'shortcutIgnored',
          { actionId, reason: normalized.ok ? 'Unable to parse shortcut.' : normalized.error },
          normalized.ok ? undefined : normalized.errorCode
        )
      )
      continue
    }
    overrides[actionId] = normalized
  }
  return overrides
}

export function normalizeWebPlatformOverrides(
  value: unknown,
  diagnostics: KeybindingFileDiagnostic[]
): Partial<Record<KeybindingPlatform, KeybindingOverrides>> {
  if (value === undefined) {
    return {}
  }
  if (!isPlainRecord(value)) {
    diagnostics.push(
      keybindingFileDiagnostic({ severity: 'error', section: 'platforms' }, 'platformsNotObject')
    )
    return {}
  }

  const result: Partial<Record<KeybindingPlatform, KeybindingOverrides>> = {}
  for (const [platform, overrides] of Object.entries(value)) {
    if (!WEB_KEYBINDING_PLATFORMS.includes(platform as KeybindingPlatform)) {
      diagnostics.push(
        keybindingFileDiagnostic(
          { severity: 'warning', section: `platforms.${platform}` },
          'unknownPlatform',
          { platform }
        )
      )
      continue
    }
    result[platform as KeybindingPlatform] = normalizeStoredWebOverrides(
      overrides,
      `platforms.${platform}`,
      diagnostics,
      platform as KeybindingPlatform
    )
  }
  return result
}

export function removeConflictingWebOverrides(
  platform: KeybindingPlatform,
  overrides: KeybindingOverrides,
  diagnostics: KeybindingFileDiagnostic[],
  ignoredActionIds: readonly KeybindingActionId[] = []
): KeybindingOverrides {
  let next = { ...overrides }
  for (let attempt = 0; attempt < 20; attempt++) {
    const conflicts = findKeybindingConflicts(platform, next, { ignoredActionIds })
    const { ignored: conflictingOverrides, yielded } = settleKeybindingConflicts(
      platform,
      conflicts,
      next
    )
    if (conflictingOverrides.size === 0) {
      return { ...next, ...yielded }
    }
    next = { ...next }
    for (const actionId of conflictingOverrides) {
      delete next[actionId]
    }
    diagnostics.push(
      keybindingFileDiagnostic(
        { severity: 'error', actionIds: Array.from(conflictingOverrides) },
        'conflictingOverrides',
        {
          actions: Array.from(conflictingOverrides).join(', ')
        }
      )
    )
  }
  return next
}
