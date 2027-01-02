import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { MobileNativeChatInputLockReason } from '../MobileNativeChatView'
import {
  MobileNativeChatUsageLimitDetails,
  useMobileNativeChatOfferedLimitRow
} from '../transcript/notices/MobileNativeChatUsageLimitStatus'
import { MobileHeldBotContext, type MobileHeldBot } from '../use-mobile-held-bot'
import type { MobileNativeChatHostOutage } from './mobile-native-chat-host-outage'
import type { MobileNativeChatAgentNotice } from './mobile-native-chat-agent-presence-copy'
import {
  MobileNativeChatStateContext,
  pickMobileNativeChatState,
  type MobileNativeChatState
} from './mobile-native-chat-state'

const NO_MESSAGES: readonly NativeChatMessage[] = []

type Shown = {
  state: MobileNativeChatState | null
  outage: MobileNativeChatHostOutage | null
  waitingText: string
  agentNotice: MobileNativeChatAgentNotice | null
  heldBot: MobileHeldBot | null
  startFailure: NativeChatMessage | null
  limitRow: NativeChatMessage | null
  error: string | null
}

/** The picked state with what its card says. */
export const MobileNativeChatShownStateContext = createContext<Shown>({
  state: null,
  outage: null,
  waitingText: '',
  agentNotice: null,
  heldBot: null,
  startFailure: null,
  limitRow: null,
  error: null
})

/** Picks the one state of a chat for its card and its transcript. */
export function MobileNativeChatStateProvider({
  lockReason,
  waitingText = '',
  hostOutage,
  agentNotice = null,
  messages = NO_MESSAGES,
  startFailure = null,
  error = null,
  children
}: {
  lockReason: MobileNativeChatInputLockReason | null
  waitingText?: string
  hostOutage: MobileNativeChatHostOutage | null
  /** What became of a terminal chat's agent: exited, or back after an exit. */
  agentNotice?: MobileNativeChatAgentNotice | null
  messages?: readonly NativeChatMessage[]
  startFailure?: NativeChatMessage | null
  error?: string | null
  children: ReactNode
}): React.JSX.Element {
  const heldBot = useContext(MobileHeldBotContext)
  const limitRow = useMobileNativeChatOfferedLimitRow(messages)
  const outage =
    lockReason === 'disconnected' || lockReason === 'unreachable' || hostOutage?.holdsSends
      ? hostOutage
      : null
  const state = pickMobileNativeChatState({
    outage: outage !== null,
    moving: heldBot?.state === 'moving' || heldBot?.state === 'moved',
    waiting: lockReason === 'waiting' && waitingText !== '',
    agent: agentNotice !== null,
    paused: heldBot?.state === 'paused',
    startFailed: startFailure !== null,
    limit: limitRow !== null,
    notSent: error !== null
  })
  const shown = useMemo(
    () => ({ state, outage, waitingText, agentNotice, heldBot, startFailure, limitRow, error }),
    [state, outage, waitingText, agentNotice, heldBot, startFailure, limitRow, error]
  )
  return (
    <MobileNativeChatStateContext value={state}>
      <MobileNativeChatShownStateContext value={shown}>
        <MobileNativeChatUsageLimitDetails>{children}</MobileNativeChatUsageLimitDetails>
      </MobileNativeChatShownStateContext>
    </MobileNativeChatStateContext>
  )
}
