import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { KeyboardLayoutSnapshot } from '../../../shared/keybindings/keyboard-layout-snapshot'

const ADDON_NAME = 'orca_keyboard_layout.node'
const requireNative = createRequire(import.meta.url)

type NativeKeyboardLayoutAddon = {
  readSnapshot: () => unknown
}

let loadAttempted = false
let addon: NativeKeyboardLayoutAddon | null = null
let readFailed = false

function isModuleNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'MODULE_NOT_FOUND'
  )
}

function requireAddon(): unknown {
  const app = getAppEnvironment()
  if (app.isPackaged()) {
    const resources = process.resourcesPath ?? join(app.getPath('exe'), '..', '..', 'Resources')
    return requireNative(join(resources, ADDON_NAME))
  }
  const appPath = app.getAppPath()
  try {
    return requireNative(join(appPath, 'out/native', ADDON_NAME))
  } catch (error) {
    if (!isModuleNotFound(error)) {
      throw error
    }
    // Unpackaged `out/main` E2E launches resolve appPath to `out/main` instead of the repo root.
    return requireNative(resolve(appPath, '..', 'native', ADDON_NAME))
  }
}

function isAddon(value: unknown): value is NativeKeyboardLayoutAddon {
  return (
    typeof value === 'object' &&
    value !== null &&
    'readSnapshot' in value &&
    typeof value.readSnapshot === 'function'
  )
}

function loadAddon(): NativeKeyboardLayoutAddon | null {
  if (loadAttempted) {
    return addon
  }
  loadAttempted = true
  try {
    const loaded: unknown = requireAddon()
    if (!isAddon(loaded)) {
      throw new Error('Unsupported macOS keyboard layout addon')
    }
    addon = loaded
  } catch (error) {
    console.warn('[keyboard-layout] Could not load macOS keyboard layout addon:', error)
  }
  return addon
}

function isKeyboardLayoutSnapshot(record: unknown): record is KeyboardLayoutSnapshot {
  return (
    typeof record === 'object' &&
    record !== null &&
    'inputSourceId' in record &&
    'keyCharacters' in record &&
    (record.inputSourceId === null || typeof record.inputSourceId === 'string') &&
    (!('layoutSourceId' in record) ||
      record.layoutSourceId === null ||
      typeof record.layoutSourceId === 'string') &&
    typeof record.keyCharacters === 'object' &&
    record.keyCharacters !== null &&
    !Array.isArray(record.keyCharacters)
  )
}

export function readMacKeyboardLayoutSnapshot(): KeyboardLayoutSnapshot | null {
  if (process.platform !== 'darwin') {
    return null
  }
  const nativeAddon = loadAddon()
  if (!nativeAddon) {
    return null
  }
  try {
    const snapshot = nativeAddon.readSnapshot()
    return isKeyboardLayoutSnapshot(snapshot) ? snapshot : null
  } catch (error) {
    if (!readFailed) {
      readFailed = true
      console.warn('[keyboard-layout] Could not read macOS keyboard layout snapshot:', error)
    }
    return null
  }
}
