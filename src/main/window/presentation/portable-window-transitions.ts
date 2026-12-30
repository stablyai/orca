import type { BrowserWindow } from 'electron'
import { createRequire } from 'node:module'
import { release } from 'node:os'
import { join } from 'node:path'
import { portableRoot } from '../../portable/portable-package'

const DWMWA_TRANSITIONS_FORCEDISABLED = 3

type SetWindowAttribute = (
  hwnd: bigint,
  attribute: number,
  value: Int32Array,
  size: number
) => number

function loadTransitionSetter(): (handle: bigint) => number {
  // The packaged speech runtime already ships Koffi outside app.asar.
  const koffi: { load(path: string): { func(signature: string): SetWindowAttribute } } =
    createRequire(__filename)(join(process.resourcesPath, 'node_modules', 'koffi'))
  const dwm = koffi.load(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'dwmapi.dll'))
  const setAttribute = dwm.func(
    'int32_t DwmSetWindowAttribute(uintptr_t, uint32_t, const void *, uint32_t)'
  )
  const disabled = new Int32Array([1])
  return (handle) =>
    setAttribute(handle, DWMWA_TRANSITIONS_FORCEDISABLED, disabled, disabled.byteLength)
}

let disableTransitions: ReturnType<typeof loadTransitionSetter> | undefined

export function configurePortableWindowTransitions(win: BrowserWindow): void {
  if (
    !portableRoot ||
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    process.env.ORCA_PORTABLE_WINDOW_ANIMATIONS === '1'
  ) {
    return
  }
  // Windows 10 can briefly expose the desktop on maximize/restore with native caption buttons.
  const [major, , build] = release().split('.').map(Number)
  if (major !== 10 || !(build < 22000)) {
    return
  }
  try {
    disableTransitions ??= loadTransitionSetter()
    const result = disableTransitions(win.getNativeWindowHandle().readBigUInt64LE())
    if (result !== 0) {
      console.warn('[window] DWM transition request failed', result)
    } else {
      console.info('[window] Portable window transitions disabled')
    }
  } catch (error) {
    console.warn('[window] Unable to configure portable window transitions', error)
  }
}
