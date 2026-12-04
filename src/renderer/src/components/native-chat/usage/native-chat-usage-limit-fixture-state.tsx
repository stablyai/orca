import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  NativeChatMessage,
  NativeChatTextBlock
} from '../../../../../shared/native-chat/native-chat-types'
import type { AgentSessionUsageLimitWindow } from '../../../../../shared/agent-session/failures/agent-session-usage-limit'
import { ProviderAccountChatButton } from '@/components/status-bar/accounts/ProviderAccountChatButton'
import {
  NativeChatOrcaStopContext,
  type NativeChatOrcaStopView
} from '../messages/notices/native-chat-orca-stop-context'
import { UsageLimitActionsContext, type UsageLimitActions } from './NativeChatUsageLimitActions'
import type { NativeChatUsageLimitAutoContinueState } from './native-chat-usage-limit-auto-continue-setting'

// Dev-only: the usage-limit stop the fixtures seed, shared by the row's and the composer's fixtures.
const MINUTE = 60_000
// Half a minute past each whole minute, so a countdown label never sits on a flip while rendering.
const OFFSET = 30_000

export type UsageLimitFixtureState = {
  agent: 'Codex' | 'Claude' | 'Antigravity'
  window?: AgentSessionUsageLimitWindow
  /** Minutes until the provider's reset; undefined for an unknown reset. */
  resetIn?: number
  /** Minutes until Orca's own continue, when it differs from the reset. */
  autoIn?: number
  auto?: 'off' | 'scheduled' | 'cancelled' | 'failed'
  account?: 'switch' | 'loading'
  handOff?: 'ready' | 'preparing' | 'none'
  frame?: boolean
  /** The account a switch moved the chat to, itself out of quota for this many minutes. */
  limitedAccount?: { email: string; resetIn: number }
  accountRecovery?: (now: number) => UsageLimitActions['accountRecovery']
}

type UsageLimitFixtureBlock = NativeChatTextBlock & Required<Pick<NativeChatTextBlock, 'failure'>>

export function usageLimitFixtureBlock(
  state: UsageLimitFixtureState,
  now: number
): UsageLimitFixtureBlock {
  const resetsAt = state.resetIn === undefined ? undefined : now + state.resetIn * MINUTE + OFFSET
  return {
    type: 'text',
    tone: 'warning',
    text: `${state.agent} hit its usage limit.`,
    usageLimitTurnItemId: 'cut-turn',
    failure: {
      kind: 'usageLimitReached',
      // A provider that names neither leaves the limit out entirely.
      ...(state.window || resetsAt !== undefined
        ? {
            usageLimit: {
              ...(state.window ? { window: state.window } : {}),
              ...(resetsAt !== undefined ? { resetsAt } : {})
            }
          }
        : {})
    },
    ...(state.frame
      ? {
          providerFrame: {
            provider: state.agent.toLowerCase(),
            kind: 'notification:error',
            payload: {
              head: '{"error":{"type":"usage_limit_reached","resets_in_seconds":8040}}',
              byteLength: 66,
              digest: 'fixture',
              truncated: false
            }
          }
        }
      : {})
  }
}

/** The stop's notice as the chat's last message, for the dock card to find. */
export function usageLimitFixtureMessages(block: NativeChatTextBlock): NativeChatMessage[] {
  return [
    {
      id: 'fixture-usage-limit',
      role: 'system',
      blocks: [block],
      timestamp: null,
      source: 'transcript'
    }
  ]
}

function autoState(
  state: UsageLimitFixtureState,
  now: number,
  cancel: () => void,
  resume: () => void
): NativeChatUsageLimitAutoContinueState | null {
  if (!state.auto || (state.resetIn === undefined && state.autoIn === undefined)) {
    return null
  }
  if (state.auto === 'scheduled') {
    return {
      kind: 'scheduled',
      resetsAt: now + (state.autoIn ?? state.resetIn ?? 0) * MINUTE + OFFSET,
      cancel
    }
  }
  return state.auto === 'cancelled' ? { kind: 'cancelled', resume } : { kind: state.auto }
}

/** The host's stop view and the row's actions for one seeded stop; `children` gets its block. */
export function UsageLimitFixtureProviders({
  state,
  active,
  children
}: {
  state: UsageLimitFixtureState
  active: boolean
  children: (block: UsageLimitFixtureBlock) => ReactNode
}): ReactNode {
  const [now] = useState(Date.now)
  // Continue ends the stop and a cancel clears the schedule, so the built fixture can be clicked through.
  const [stopped, setStopped] = useState(active)
  const [auto, setAuto] = useState(state.auto)
  const view = useMemo<NativeChatOrcaStopView>(
    () => ({
      hostLabel: null,
      remoteHost: false,
      continueAvailable: false,
      offeredTurnItemId: null,
      continueNow: () => {},
      usageLimitTurnItemId: stopped ? 'cut-turn' : null,
      // The clock cancels a schedule and the same clock turns a cancelled cut back on.
      usageLimitAutoContinue: autoState(
        { ...state, auto },
        now,
        () => setAuto('cancelled'),
        () => setAuto('scheduled')
      ),
      ...(state.limitedAccount
        ? {
            usageLimitLimitedAccount: state.limitedAccount.email,
            usageLimitContinueAt: now + state.limitedAccount.resetIn * MINUTE + OFFSET
          }
        : {}),
      continueUsageLimit: () => setStopped(false)
    }),
    [stopped, state, auto, now]
  )
  const actions = useMemo<UsageLimitActions>(
    () => ({
      account:
        state.account === undefined ? null : (
          <ProviderAccountChatButton
            provider={state.agent === 'Antigravity' ? 'antigravity' : 'claude'}
            target={{ kind: 'local' }}
            disabled={state.account === 'loading'}
            busy={state.account === 'loading'}
          />
        ),
      disabled: state.handOff === 'preparing' || state.account === 'loading',
      accountRecovery: state.accountRecovery?.(now),
      preparing: state.handOff === 'preparing',
      ...(state.handOff === 'none' ? {} : { handOff: () => {} })
    }),
    [state, now]
  )
  const block = useMemo(() => usageLimitFixtureBlock(state, now), [state, now])
  return (
    <NativeChatOrcaStopContext.Provider value={view}>
      <UsageLimitActionsContext.Provider value={actions}>
        {children(block)}
      </UsageLimitActionsContext.Provider>
    </NativeChatOrcaStopContext.Provider>
  )
}
