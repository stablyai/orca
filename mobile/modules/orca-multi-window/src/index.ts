import { requireOptionalNativeModule } from 'expo-modules-core'

export type OrcaWindowInfo = {
  /** Empty for the main window. */
  windowId: string
  /** The route a new window was opened on, or empty. */
  route: string
  secondary: boolean
}

export type OrcaMultiWindowNativeModule = {
  getWindowInfo(): OrcaWindowInfo
  openInNewWindow(route: string, sideBySide: boolean): boolean
}

/** Null off Android and in a binary built before the module existed. */
export const OrcaMultiWindow =
  requireOptionalNativeModule<OrcaMultiWindowNativeModule>('OrcaMultiWindow')
