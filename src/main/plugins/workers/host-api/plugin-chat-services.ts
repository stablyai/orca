import type { PluginHostCallScope } from './plugin-host-call-scope'

/** What `chat.open` and `chat.close` run on; both throw a `PluginHostCallError` when refused.
 *  Not runtime RPCs, so no paired device, teammate or CLI gains them. */
export type PluginChatServices = {
  /** Resolves whether a window took the request to show it. */
  open(chatId: string, scope: PluginHostCallScope): Promise<boolean>
  close(chatId: string, scope: PluginHostCallScope): Promise<void>
}

export type PluginListedHost = { id: string; name: string; connected: boolean }
