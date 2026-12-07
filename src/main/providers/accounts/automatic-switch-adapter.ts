import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'

export type AutomaticSwitchProvider = AgentSessionRecord['provider']

export type AutomaticAccountSwitchCut = {
  id: string
  record: AgentSessionRecord
  cut: HostUsageLimitCut & { turnEndedAt: number }
  home: AgentSessionAccountHome
  launchedAccountId?: string
}

export type HostAutomaticAccountSwitchRequest = {
  provider: AutomaticSwitchProvider
  hostId: string
  cuts: readonly AutomaticAccountSwitchCut[]
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
}

export type AutomaticAccountSwitchResult = AutomaticAccountSwitchCut & {
  movedTo?: string
  reserveCrunch?: true
  /** No account had room for these chats' model, so they continue on `to`. */
  modelFallback?: { to: string; chats: readonly AutomaticAccountSwitchCut[] }
}

export function automaticSwitchResult(
  trigger: AutomaticAccountSwitchCut,
  candidate: { label: string; reserveCrunch?: true; modelFallback?: true },
  modelFallback: AutomaticAccountSwitchResult['modelFallback']
): AutomaticAccountSwitchResult {
  return {
    ...trigger,
    movedTo: candidate.label,
    ...(candidate.reserveCrunch ? { reserveCrunch: true } : {}),
    ...(candidate.modelFallback && modelFallback ? { modelFallback } : {})
  }
}

export type AutomaticSwitchAdapter = {
  provider: AutomaticSwitchProvider
  label: string
  after(): number
  idle(): boolean
  stateKey(now: number): string
  holdsAcquire?: boolean
  switch(
    request: HostAutomaticAccountSwitchRequest
  ): Promise<AutomaticAccountSwitchResult | undefined>
}
