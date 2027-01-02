import { createContext, useContext } from 'react'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'

// Only `runtime:` servers have their own relayed RPC client; local and `ssh:` targets share the paired desktop's.
function normalizeScopeExecutionHost(executionHostId: string | null | undefined): string {
  const trimmed = executionHostId?.trim()
  if (!trimmed || !trimmed.startsWith('runtime:')) {
    return LOCAL_EXECUTION_HOST_ID
  }
  return canonicalExecutionHostId(trimmed) ?? trimmed
}

/** Explicit unresolved computer scope: never inherits ambient host context or unscoped fallback marks. */
export const UNRESOLVED_MOBILE_AGENT_HOST = '\0unresolved'

/** Canonical cache scope for one computer: a paired host or a server it relays. */
export function mobileAgentHostKey(
  hostId: string | null | undefined,
  executionHostId?: string | null
): string | undefined {
  if (!hostId) {
    return undefined
  }
  if (hostId === UNRESOLVED_MOBILE_AGENT_HOST) {
    return UNRESOLVED_MOBILE_AGENT_HOST
  }
  const newline = hostId.indexOf('\n')
  if (newline !== -1) {
    const paired = hostId.slice(0, newline).trim()
    if (!paired) {
      return undefined
    }
    const rawExec = executionHostId !== undefined ? executionHostId : hostId.slice(newline + 1)
    return `${paired}\n${normalizeScopeExecutionHost(rawExec)}`
  }
  const paired = hostId.trim()
  if (!paired) {
    return undefined
  }
  return `${paired}\n${normalizeScopeExecutionHost(executionHostId)}`
}

/** Active computer scope (`mobileAgentHostKey`) for custom agent names and icons in a subtree. */
export const MobileAgentHostContext = createContext<string | undefined>(undefined)

export function useMobileAgentHostScope(): string | undefined {
  return useContext(MobileAgentHostContext)
}
