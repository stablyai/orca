import type { NativeChatUsageLimitCut } from '../../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { NativeChatUsageLimitAutoContinueState } from '../../usage/native-chat-usage-limit-auto-continue-setting'
import { createContext, useContext } from 'react'

/** Host stop details; only hosts known not to support continuation suppress Continue. */
export type NativeChatOrcaStopView = {
  hostLabel: string | null
  remoteHost: boolean
  /** The WSL distro a WSL host runs in, so failure rows can name where an agent is missing. */
  wslDistro?: string | null
  continueAvailable: boolean
  offeredTurnItemId: string | null
  continueNow: () => void
  /** The latest unresolved usage-limit cut in the journal, even while sending or temporarily blocked. */
  usageLimitCut?: NativeChatUsageLimitCut | null
  usageLimitTurnItemId: string | null
  /** The failed cut another saved account may take over now; its turn line says so. */
  usageLimitSwitchHold?: NativeChatUsageLimitCut | null
  /** The latest root turn when nothing was sent since (`latestNativeChatTurnItemIdSinceSend`). */
  currentTurnItemId?: string | null
  usageLimitAutoContinue?: NativeChatUsageLimitAutoContinueState | null
  /** Settled: this host can't auto-continue by this machine's setting, so offer no control for it. */
  usageLimitAutoContinueUnavailable?: boolean
  /** When Continue past the usage limit applies; earlier than its reset after an account switch. */
  usageLimitContinueAt?: number
  /** The account the chat moved to, itself out of quota until `usageLimitContinueAt`. */
  usageLimitLimitedAccount?: string
  onUsageLimitHandOffStarted?: () => void
  usageLimitContinueDisabled?: boolean
  continueUsageLimit: (hadFocus?: boolean) => void
  /** The error row of a turn a lost connection ended; it gets Continue. */
  networkFailureRowId?: string | null
  /** Orca continues that turn by itself once the API answers again. */
  networkAutoWaiting?: boolean
  cancelNetworkAutoContinue?: () => void
  continueNetworkFailure?: (hadFocus?: boolean) => void
}

export const NativeChatOrcaStopContext = createContext<NativeChatOrcaStopView>({
  hostLabel: null,
  remoteHost: false,
  continueAvailable: false,
  offeredTurnItemId: null,
  continueNow: () => {},
  usageLimitTurnItemId: null,
  continueUsageLimit: () => {}
})

export function useNativeChatOrcaStopView(): NativeChatOrcaStopView {
  return useContext(NativeChatOrcaStopContext)
}
