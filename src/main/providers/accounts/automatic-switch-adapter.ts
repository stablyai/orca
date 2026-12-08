import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  ChatModelFallback,
  SharedModelFallback
} from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { AutomaticAccountSwitchSkipReason } from './automatic-switch-reason'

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
  /** Saves a chat's move to its fallback model or, with `end`, takes it back. False: not saved. */
  markModelFallback?: (
    cut: AutomaticAccountSwitchCut,
    fallback: ChatModelFallback,
    end?: true
  ) => Promise<boolean>
}

export type AutomaticAccountSwitchSkip = {
  cut: AutomaticAccountSwitchCut
  reason: AutomaticAccountSwitchSkipReason
}

export type AutomaticAccountSwitchResult =
  | (AutomaticAccountSwitchCut & {
      movedTo?: string
      handled?: readonly AutomaticAccountSwitchCut[]
      /** No account had room for these chats' model, so they continue on `to`. */
      modelFallback?: SharedModelFallback<AutomaticAccountSwitchCut>
      skippedReasons?: readonly AutomaticAccountSwitchSkip[]
    })
  | { reasons: readonly AutomaticAccountSwitchSkip[] }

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
