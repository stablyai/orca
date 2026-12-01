import { useEffect, useLayoutEffect, useMemo } from 'react'
import type { ExecutionHostId } from '../../../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../../../bots/host-bots-read'
import { recomputeOn } from '../../../../hooks/recompute-on'
import { useNow } from '../../../../hooks/use-now'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import {
  MobileAgentMessageContext,
  MobileAgentMessageOpenContext,
  createMobileAgentMessageSource
} from './mobile-agent-message-context'
import type { MobileAgentSenderStore } from './mobile-agent-sender-store'

export function MobileAgentMessageProvider({
  hostId,
  executionHost,
  hostKey,
  worktreeId,
  store,
  tabs,
  terminals,
  scopeKey,
  open,
  children
}: {
  hostId?: string
  executionHost?: ExecutionHostId
  hostKey?: string
  worktreeId?: string
  store?: MobileAgentSenderStore
  tabs: readonly MobileSessionTab[]
  terminals: readonly { handle: string; agentIdentity?: string }[]
  scopeKey: unknown
  open?: React.ContextType<typeof MobileAgentMessageOpenContext>
  children: React.ReactNode
}) {
  const resolvedHostKey = hostKey ?? (hostId ? hostBotsKey(hostId, executionHost) : undefined)
  const source = useMemo(
    () =>
      recomputeOn([scopeKey, resolvedHostKey, worktreeId, store], () =>
        createMobileAgentMessageSource(resolvedHostKey, worktreeId, store)
      ),
    [scopeKey, resolvedHostKey, worktreeId, store]
  )
  const now = useNow(60_000)
  useLayoutEffect(() => source.update(tabs, terminals, now), [source, tabs, terminals, now])
  useEffect(() => () => source.dispose(), [source])
  return (
    <MobileAgentMessageOpenContext.Provider value={open}>
      <MobileAgentMessageContext.Provider value={source}>
        {children}
      </MobileAgentMessageContext.Provider>
    </MobileAgentMessageOpenContext.Provider>
  )
}
