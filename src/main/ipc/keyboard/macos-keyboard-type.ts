import { app } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const requireNative = createRequire(import.meta.url)
let readNativeType: (() => unknown) | null | undefined

function loadNativeReader(): (() => unknown) | null {
  try {
    const addon: unknown = requireNative(
      join(
        app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'out/native'),
        'orca_menu_dead_key.node'
      )
    )
    if (typeof addon === 'object' && addon !== null && 'keyboardType' in addon) {
      const { keyboardType } = addon
      return typeof keyboardType === 'function' ? () => keyboardType() : null
    }
  } catch (error) {
    console.warn('[keyboard] Could not read the macOS keyboard type:', error)
  }
  return null
}

/** Physical type (ANSI, ISO, JIS...) of the keyboard used last; null when it cannot be read. */
export function readMacKeyboardType(): number | null {
  if (readNativeType === undefined) {
    readNativeType = loadNativeReader()
  }
  const type = readNativeType?.()
  return typeof type === 'number' ? type : null
}
