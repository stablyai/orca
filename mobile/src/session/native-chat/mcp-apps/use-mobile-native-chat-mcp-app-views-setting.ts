import { useEffect, useState } from 'react'
import { settingsField, settingsMember } from '../../../settings/mobile-settings-projection'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

const READ_AGAIN_AFTER_MS = 30_000

const mcpAppViewsSettingRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.native-chat-mcp-app-views-or-skip',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: (raw) => {
      const settings = raw == null ? undefined : settingsMember(raw)
      const value = settings == null ? undefined : settingsField(settings, 'nativeChatMcpAppViews')
      return {
        compatible: true,
        variant: 'mcp-app-views',
        // Absent means on, as on the desktop; only an explicit false turns the cards off.
        value: value !== false,
        salvage: { droppedPaths: [], droppedCount: 0 }
      }
    }
  })
)

// One read per host shared by every card, read again when it is older than half a minute.
const answers = new WeakMap<RpcClient, { at: number; on: Promise<boolean> }>()

function readSetting(client: RpcClient): Promise<boolean> {
  const kept = answers.get(client)
  if (kept && Date.now() - kept.at < READ_AGAIN_AFTER_MS) {
    return kept.on
  }
  const on = mcpAppViewsSettingRead
    .request(client)
    .then((response) => {
      const read = mcpAppViewsSettingRead.interpret(response)
      return read.accepted ? read.value : true
    })
    .catch(() => true)
  answers.set(client, { at: Date.now(), on })
  return on
}

/**
 * The desktop's "MCP App views" setting, as the chat's host reports it: null until it answers.
 * A host that cannot answer counts as on, so a phone never hides views a desktop shows.
 */
export function useMobileNativeChatMcpAppViewsSetting(client: RpcClient): boolean | null {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    let current = true
    void readSetting(client).then((value) => {
      if (current) {
        setOn(value)
      }
    })
    return () => {
      current = false
    }
  }, [client])
  return on
}
