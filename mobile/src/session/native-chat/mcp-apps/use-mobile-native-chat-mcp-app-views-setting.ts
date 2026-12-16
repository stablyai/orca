import { useCallback, useSyncExternalStore } from 'react'
import { settingsField, settingsMember } from '../../../settings/mobile-settings-projection'
import { subscribeSharedClientEvents } from '../../../transport/connection/shared-client-events'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

type Mode = 'expanded' | 'collapsed' | 'disabled'
const SETTING_KEY = 'nativeChatMcpAppViews'

const mcpAppViewsSettingRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.native-chat-mcp-app-views-or-skip',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: (raw) => {
      const settings = raw == null ? undefined : settingsMember(raw)
      const value = settings == null ? undefined : settingsField(settings, SETTING_KEY)
      return {
        compatible: true,
        variant: 'mcp-app-views',
        value:
          value === 'disabled' || value === false
            ? ('disabled' as const)
            : value === 'collapsed'
              ? ('collapsed' as const)
              : ('expanded' as const),
        salvage: { droppedPaths: [], droppedCount: 0 }
      }
    }
  })
)

/** One host's answer, shared by every card of its chats and kept current while any is mounted. */
class McpAppViewsSetting {
  private value: Mode | null = null
  private readonly listeners = new Set<() => void>()
  private stopEvents?: () => void
  private reads = 0

  constructor(private readonly client: RpcClient) {}

  getSnapshot = (): Mode | null => this.value

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      // The host names the settings that changed; a new connection may have missed some. Listening
      // starts before the first read, so a change in between is not lost.
      this.stopEvents = subscribeSharedClientEvents(this.client, (event) => {
        if (
          (event.type === 'ready' && 'replayed' in event) ||
          (event.type === 'settingsChanged' &&
            (!Array.isArray(event.keys) || event.keys.includes(SETTING_KEY)))
        ) {
          this.read()
        }
      })
      this.read()
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        this.stopEvents?.()
        this.stopEvents = undefined
        this.reads += 1
        // Nobody follows the host now, so its answer may go stale: the next card waits for a new one.
        this.value = null
      }
    }
  }

  private read(): void {
    const read = ++this.reads
    void mcpAppViewsSettingRead
      .request(this.client)
      .then((response) => {
        const answer = mcpAppViewsSettingRead.interpret(response)
        return answer.accepted ? answer.value : ('collapsed' as const)
      })
      // If settings are unavailable, wait for a deliberate tap before loading.
      .catch(() => 'collapsed' as const)
      .then((value) => {
        if (read === this.reads && value !== this.value) {
          this.value = value
          for (const listener of this.listeners) {
            listener()
          }
        }
      })
  }
}

const settings = new WeakMap<RpcClient, McpAppViewsSetting>()

function settingOf(client: RpcClient): McpAppViewsSetting {
  let setting = settings.get(client)
  if (!setting) {
    setting = new McpAppViewsSetting(client)
    settings.set(client, setting)
  }
  return setting
}

/**
 * The desktop's "MCP App views" setting, as the chat's host reports it, kept current while a card
 * is mounted. Null until this host answers: another host's answer never stands in for it.
 */
export function useMobileNativeChatMcpAppViewsSetting(client: RpcClient): Mode | null {
  const setting = settingOf(client)
  const subscribe = useCallback((listener: () => void) => setting.subscribe(listener), [setting])
  return useSyncExternalStore(subscribe, setting.getSnapshot, setting.getSnapshot)
}
