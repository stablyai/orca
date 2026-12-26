import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  readLocalFailureLaunchedAccount,
  type FailureLaunchedAccount
} from '@/runtime/native-chat/journal/structured-agent-session-journal-reads'
import type { NativeChatClaudePin } from '../claude-account/use-native-chat-claude-account'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isStructuredAgentSessionStartFailureRow } from '../../../../../shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import { useManagedAccountSignIn } from './native-chat-managed-account-sign-in'
import type { NativeChatHostSetup, NativeChatSignIn } from './native-chat-host-setup'
import {
  activeManagedSignInAccountId,
  activeSignInAccountLabel,
  launchedManagedSignInAccountId
} from './native-chat-sign-in-account'

const LOCAL = { kind: 'local' } as const

/** What a failed turn's row needs to sign in its own account; undefined off this computer. */
export function useSavedAccountChat(
  input: {
    agent: string
    sessionId: string
    target: RuntimeClientTarget
    failure: unknown
    claudePin?: NativeChatClaudePin
  },
  failureRows: number,
  systemSignIn: NativeChatSignIn | null | undefined
): NativeChatHostSetup['savedAccountChat'] {
  const { agent, sessionId, failure } = input
  const local = input.target.kind === 'local'
  const pinned = input.claudePin === 'unknown' ? undefined : input.claudePin !== undefined
  return useMemo(
    () =>
      local && (agent === 'claude' || agent === 'codex')
        ? { agent, sessionId, failure, failureRows, systemSignIn, pinned }
        : undefined,
    [local, agent, sessionId, failure, failureRows, systemSignIn, pinned]
  )
}

/** Asked of the host because the transcript never carries account ids: undefined until it answers,
 *  a null id when it recorded none. Asked again when bots change, which can move the chat's pin. */
function useFailedTurnAccount(
  sessionId: string | undefined,
  rowId: string | undefined
): FailureLaunchedAccount | undefined {
  const [answer, setAnswer] = useState<(FailureLaunchedAccount & { rowId: string }) | null>(null)
  useEffect(() => {
    if (sessionId === undefined || rowId === undefined) {
      return
    }
    let latest = 0
    const read = (): void => {
      latest += 1
      const asked = latest
      const settle = (account: FailureLaunchedAccount | null): void => {
        if (asked !== latest) {
          return
        }
        // A failed re-read keeps the account the row ran on; naming it as the pin claims no next one.
        setAnswer((known) => {
          const ranOn = known?.rowId === rowId ? known.accountId : null
          return { rowId, ...(account ?? { accountId: ranOn, pinnedAccountId: ranOn }) }
        })
      }
      void readLocalFailureLaunchedAccount(sessionId, rowId).then(settle, () => settle(null))
    }
    read()
    const unsubscribe = onBotsChanged(read, LOCAL_EXECUTION_HOST_ID, { kinds: ['bot'] })
    return () => {
      latest += 1
      unsubscribe()
    }
  }, [sessionId, rowId])
  return answer && answer.rowId === rowId ? answer : undefined
}

/** The chat's setup for one not-signed-in row, with Sign in and names for the account that row's turn
 *  ran on rather than the selected one; undefined until the host says which. */
export function useNativeChatFailedTurnSetup(
  setup: NativeChatHostSetup | null,
  row: {
    rowId: string | undefined
    account: AgentSessionAccountKind | undefined
    /** The row offers no Sign in, so its account doesn't matter. */
    settled: boolean
    /** The row reports a message that never reached a turn. */
    sent: boolean
  }
): NativeChatHostSetup | null | undefined {
  const t = useTranslate()
  const saved = row.settled ? undefined : setup?.savedAccountChat
  // A failed start has no turn to ask about; it was tried on the selection.
  const chat =
    !row.sent &&
    row.account !== 'system' &&
    row.rowId !== undefined &&
    !isStructuredAgentSessionStartFailureRow(row.rowId)
      ? saved
      : undefined
  const agent = saved?.agent ?? 'claude'
  const recorded = useFailedTurnAccount(chat?.sessionId, chat && row.rowId)
  const accountId = useAppStoreKey('settings', (settings) =>
    launchedManagedSignInAccountId(settings, agent, recorded?.accountId ?? null)
  )
  const selectedId = useAppStoreKey('settings', (settings) =>
    activeManagedSignInAccountId(settings, { agent, account: 'managed', target: LOCAL })
  )
  const label = useAppStoreKey('settings', (settings) =>
    activeSignInAccountLabel({ settings, rateLimits: {} }, { agent, target: LOCAL }, accountId)
  )
  // A pinned chat stays on its own account, so the selection isn't what comes next.
  const pinnedId = recorded?.pinnedAccountId ?? null
  const nextId = pinnedId ?? selectedId
  const nextLabel = useAppStoreKey('settings', (settings) =>
    activeSignInAccountLabel({ settings, rateLimits: {} }, { agent, target: LOCAL }, nextId)
  )
  const signIn = useManagedAccountSignIn(agent, accountId, chat?.failure, chat?.failureRows ?? 0)
  const systemLabel = t('accounts.claude.systemDefault', 'System default')
  // A pinned chat never runs on System default again, so signing that in fixes nothing here.
  if (setup && saved?.agent === 'claude' && row.account === 'system' && saved.pinned) {
    return { ...setup, signIn: null, signInAccountLabel: undefined, switchedToSignInAccount: false }
  }
  // Claude only: a Codex terminal keeps the selected account's home, so its login can't be the system one.
  if (setup && saved?.agent === 'claude' && row.account === 'system' && selectedId) {
    return {
      ...setup,
      signIn: saved.systemSignIn === undefined ? setup.signIn : saved.systemSignIn,
      // No next account named: the selected one can run on this same login.
      signInAccountLabel: systemLabel,
      switchedToSignInAccount: false
    }
  }
  if (!setup || !chat) {
    return setup
  }
  if (recorded === undefined) {
    return undefined
  }
  if (!accountId) {
    return { ...setup, signInAccountLabel: undefined, switchedToSignInAccount: false }
  }
  return {
    ...setup,
    signIn,
    signInAccountLabel: label,
    ...(accountId === nextId ? {} : { nextAccountLabel: nextId ? nextLabel : systemLabel }),
    // A pinned chat is never switched, whatever the selection did.
    ...(accountId === nextId && !pinnedId ? {} : { switchedToSignInAccount: false })
  }
}
