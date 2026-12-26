import { requireOptionalNativeModule } from 'expo-modules-core'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'

/** Placed in fractions of the visible icon, which `left: 0, top: 0, width: 1, height: 1` fills. */
export type HomeShortcutLayer = {
  uri: string
  left: number
  top: number
  width: number
  height: number
}

export type HomeShortcutIcon = {
  background: string
  layers: readonly HomeShortcutLayer[]
  text?: { value: string; color: string }
}

/** What a pinned shortcut remembers beside its icon, which Android never gives back. */
export type PinnedHomeShortcut = {
  id: string
  /** The computer it was added from, whose changes it follows: another may list the same bot id. */
  pairedHostId: string
  executionHost: ExecutionHostId
  /** The name and picture it was last drawn from. */
  look: string
}

export type HomeShortcut = PinnedHomeShortcut & {
  label: string
  url: string
  icon: HomeShortcutIcon
}

export type OrcaHomeShortcutsModule = {
  isPinSupported(): boolean
  pinned(): Promise<PinnedHomeShortcut[]>
  /** Asks the launcher, which asks the user; false when the launcher takes no request. */
  requestPin(shortcut: HomeShortcut): Promise<boolean>
  /** False when Android rate-limits the update. */
  update(shortcut: HomeShortcut): Promise<boolean>
}

/** Null off Android and in a binary built before the module existed. */
export const OrcaHomeShortcuts =
  requireOptionalNativeModule<OrcaHomeShortcutsModule>('OrcaHomeShortcuts')
