import { toast } from 'sonner'

const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 60_000

/** A mod's `$.ui.toast`. Keyed by its words, so a chat open in two panes shows it once. */
export function showNativeChatModToast(
  sessionId: string,
  { plugin, text, timeoutMs }: { plugin: string; text: string; timeoutMs: number | null }
): void {
  toast(text, {
    id: `mod-toast:${JSON.stringify([sessionId, plugin, text])}`,
    // Whose words these are: a mod's toast must not read as Orca's own.
    description: plugin,
    ...(timeoutMs === null
      ? {}
      : { duration: Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, timeoutMs)) })
  })
}
