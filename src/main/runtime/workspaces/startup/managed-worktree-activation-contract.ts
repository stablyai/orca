import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { RpcContext } from '../../rpc/core'
import type { RpcCallerScope } from '../../rpc/callers/rpc-caller-scope'

export type ManagedWorktreeActivationOptions = {
  notifyClients?: boolean
  clientKind?: 'mobile' | 'runtime'
  navigation?: RuntimeNavigationTarget
  reader: RpcCallerScope | undefined
  plugin?: RpcContext['plugin']
  signal?: AbortSignal
}

export type ManagedWorktreeActivationResult = {
  repoId: string
  worktreeId: string
  activated: boolean
  sleepingAgentWake: 'requested' | 'unsupported-headless' | 'not-applicable'
  hostWindow?: 'requested' | 'none' | 'unavailable'
}
