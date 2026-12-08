import { installSiblingRequire } from '../../shared/runtime/install-sibling-require'

export type WindowsNativeRegistryValue = {
  name?: unknown
  type?: unknown
  value?: unknown
}

export type WindowsNativeRegistryModule = {
  HK: { CU: number; LM: number }
  getRegistryKey: (
    root: number,
    path: string
  ) => Record<string, WindowsNativeRegistryValue | undefined> | null | undefined
}

export const WINDOWS_REG_SZ = 1
export const WINDOWS_REG_EXPAND_SZ = 2
export const WINDOWS_REG_DWORD = 4
export const WINDOWS_REG_MULTI_SZ = 7

const requireFromMain = installSiblingRequire(__filename)

export function loadWindowsNativeRegistry(): WindowsNativeRegistryModule {
  // Non-Windows installs omit this optional dependency; resolve it only when called.
  return requireFromMain('@orca/windows-registry') as WindowsNativeRegistryModule
}
