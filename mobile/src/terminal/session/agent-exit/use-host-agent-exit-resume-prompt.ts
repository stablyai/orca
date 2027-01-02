import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import { defineHostQuery, useHostQuery } from '../../../query/host-query'
import { useHostSettingsChangeSignal } from '../../../query/settings-change-signal'
import { settingsSignal } from '../../../query/settings-query-signal'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import type { RpcCompatibleReader } from '../../../transport/rpc/rpc-operation-contract'
import { settingsField, settingsMember } from '../../../settings/mobile-settings-projection'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../transport/connection/connection-state'

const AGENT_EXIT_RESUME_PROMPT_KEY = 'terminalAgentExitResumePrompt'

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
    value: settings == null || settingsField(settings, AGENT_EXIT_RESUME_PROMPT_KEY) !== false,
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

const NO_INPUT = {}

// A host's settingsChanged for the key marks it stale; a host without the event is reread on each mount and
// foreground.
const agentExitResumePromptQuery = defineHostQuery({
  family: 'settings.agentExitResumePrompt',
  staleTime: 0,
  refetchOnWindowFocus: true,
  gcTime: 30 * 60_000,
  signal: settingsSignal([AGENT_EXIT_RESUME_PROMPT_KEY]),
  fetch: async (client, _target, _input: typeof NO_INPUT, previous: boolean | undefined) => {
    const read = agentExitResumePromptRead.interpret(
      await agentExitResumePromptRead.request(client)
    )
    return read.accepted ? read.value : (previous ?? true)
  }
})

/** Whether the host asks to resume a terminal's exited agent; follows the host's setting while connected. */
export function useHostAgentExitResumePrompt(
  hostId: string,
  client: RpcClient | null,
  connState: ConnectionState
): boolean {
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const signalled = useHostSettingsChangeSignal(hostId, client)
  const { data } = useHostQuery(
    agentExitResumePromptQuery,
    { hostId, client },
    { exec },
    NO_INPUT,
    { enabled: connState === 'connected', staleTime: signalled ? Infinity : undefined }
  )
  // Older hosts omit it; absence means desktop's default, on.
  return data ?? true
}
