import { requireOptionalNativeModule, type NativeModule } from 'expo-modules-core'

type OrcaShortcutsEvents = {
  /** A Shortcut queued a send while the app was running. */
  onSendQueued: () => void
}

declare class OrcaShortcutsModule extends NativeModule<OrcaShortcutsEvents> {
  /** The bot list Shortcuts shows, as JSON; null before the app first saved one. */
  readBots(): string | null
  saveBots(json: string): void
  /** Sends Shortcuts queued and JS hasn't finished, as a JSON array. */
  pendingSends(): string
  finishSend(id: string): void
}

/** Null on Android, the web and in a binary built before the module existed. */
export const OrcaShortcuts = requireOptionalNativeModule<OrcaShortcutsModule>('OrcaShortcuts')
