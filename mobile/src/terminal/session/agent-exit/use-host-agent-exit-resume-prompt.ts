import { useEffect, useState } from 'react'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import type { RpcCompatibleReader } from '../../../transport/rpc/rpc-operation-contract'
import { settingsField, settingsMember } from '../../../settings/mobile-settings-projection'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../transport/connection/connection-state'

const readAgentExitResumePrompt: RpcCompatibleReader<
  unknown,
  'agent-exit-resume-prompt',
  boolean
> = (raw) => {
  const settings = raw == null ? undefined : settingsMember(raw)
  return {
    compatible: true,
    variant: 'agent-exit-resume-prompt',
    // Older hosts omit it; absence means desktop's default, on.
    value: settings == null || settingsField(settings, 'terminalAgentExitResumePrompt') !== false,
    salvage: { droppedPaths: [], droppedCount: 0 }
  }
}

const agentExitResumePromptRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.agent-exit-resume-prompt-or-skip',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: readAgentExitResumePrompt
  })
)

/** Whether the host asks to resume a terminal's exited agent; read once per connection. */
export function useHostAgentExitResumePrompt(
  client: RpcClient | null,
  connState: ConnectionState
): boolean {
  const [enabled, setEnabled] = useState(true)
  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let stale = false
    void agentExitResumePromptRead
      .request(client)
      .then((response) => {
        const read = agentExitResumePromptRead.interpret(response)
        if (!stale && read.accepted) {
          setEnabled(read.value)
        }
      })
      .catch(() => {
        // Keep the current answer when the host is unreachable.
      })
    return () => {
      stale = true
    }
  }, [client, connState])
  return enabled
}
