import { requireOptionalNativeModule, type NativeModule } from 'expo-modules-core'

type OrcaShortcutsEvents = {
  /** A Shortcut queued a send while the app was running. */
  onSendQueued: () => void
}

declare class OrcaShortcutsModule extends NativeModule<OrcaShortcutsEvents> {
  /** The bot list Shortcuts shows, as JSON; null before the app first saved one. */
  readBots(): string | null
  saveBots(json: string): void
  /** Unfinished sends as a JSON array; this and the two below throw while the phone is locked. */
  pendingSends(): string
  /** Records the chat a send is being tried in, and whether it asked to queue there; null once the
   *  computer is known not to have it. */
  noteTry(id: string, sessionId: string | null, queued: boolean | null): void
  finishSend(id: string): void
}

/** Null on Android, the web and in a binary built before the module existed. */
export const OrcaShortcuts = requireOptionalNativeModule<OrcaShortcutsModule>('OrcaShortcuts')
