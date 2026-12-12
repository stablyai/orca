import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcCompatibleReader } from '../transport/rpc/rpc-operation-contract'
import { hostAgentLaunchFromReply, type HostAgentLaunch } from './host-agent-launch-model'

const hostAgentLaunchReader: RpcCompatibleReader<
  unknown,
  'host-agent-launch',
  HostAgentLaunch | null
> = (raw) => ({
  compatible: true,
  variant: 'host-agent-launch',
  value: hostAgentLaunchFromReply(raw),
  salvage: { droppedPaths: [], droppedCount: 0 }
})

export const hostAgentLaunchRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.host-agent-launch-or-skip',
    method: 'settings.getAgentLaunch',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: hostAgentLaunchReader
  })
)

// Replies with the host's launch settings after the change, so the page shows what it kept.
export const hostAgentLaunchMutate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.mutate-host-agent-launch-or-skip',
    method: 'settings.mutateAgentLaunch',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: hostAgentLaunchReader
  })
)
