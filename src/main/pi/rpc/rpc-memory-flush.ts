import { StructuredMemoryFlushBridge } from '../../native-chat/agent-session-wire/structured-memory-flush-bridge'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { PiRpcSessionDeps } from './rpc-session-contracts'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { PI_MEMORY_FLUSH_ENV } from '../managed-extensions/memory-flush-extension-source'

export async function openPiMemoryFlushBridge(
  deps: PiRpcSessionDeps,
  input: StructuredAgentSessionAcquireInput,
  launch: PiRpcResolvedLaunch,
  assertCurrent: () => void
): Promise<StructuredMemoryFlushBridge | undefined> {
  const prepare = deps.automaticMemoryFlush
  if (!prepare) {
    return undefined
  }
  if (!launch.memoryFlushExtension) {
    throw new Error('Pi memory preservation extension is unavailable')
  }
  return StructuredMemoryFlushBridge.open(
    (signal) => prepare({ sessionId: input.identity.sessionId, fence: input.fence, signal }),
    assertCurrent
  )
}

export function withPiMemoryFlushBridge(
  launch: ProviderProcessLaunch,
  bridge: StructuredMemoryFlushBridge | undefined,
  configurationFile?: string
): ProviderProcessLaunch {
  return {
    ...launch,
    env: {
      ...launch.env,
      ...(bridge
        ? {
            [PI_MEMORY_FLUSH_ENV]: configurationFile
              ? JSON.stringify({ configurationFile })
              : bridge.configuration
          }
        : {})
    },
    envToDelete: [...(launch.envToDelete ?? []), ...(bridge ? [] : [PI_MEMORY_FLUSH_ENV])]
  }
}
