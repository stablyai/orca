import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { readLocalFailureLaunchedAccountId } from '@/runtime/native-chat/journal/structured-agent-session-journal-reads'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { isStructuredAgentSessionStartFailureRow } from '../../../../../shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import { useManagedAccountSignIn } from './native-chat-managed-account-sign-in'
import type {
  NativeChatHostSetup,
  NativeChatSignIn,
  NativeChatHostSetupInput
} from './native-chat-host-setup'
import {
  activeManagedSignInAccountId,
  activeSignInAccountLabel,
  launchedManagedSignInAccountId
} from './native-chat-sign-in-account'

const LOCAL = { kind: 'local' } as const

/** What a failed turn's row needs to sign in its own account; undefined off this computer. */
export function useSavedAccountChat(
  input: { agent: string; sessionId: string; target: RuntimeClientTarget; failure: unknown },
  failureRows: number,
  systemSignIn: NativeChatSignIn | null | undefined
): NativeChatHostSetup['savedAccountChat'] {
  const { agent, sessionId, failure } = input
  const local = input.target.kind === 'local'
  return useMemo(
    () =>
      local && (agent === 'claude' || agent === 'codex')
        ? { agent, sessionId, failure, failureRows, systemSignIn }
        : undefined,
    [local, agent, sessionId, failure, failureRows, systemSignIn]
  )
}

/** Asked of the host because the transcript never carries account ids: undefined until it answers,
 *  null when it recorded none. */
function useFailedTurnAccountId(
  sessionId: string | undefined,
  rowId: string | undefined
): string | null | undefined {
  const [answer, setAnswer] = useState<{ rowId: string; accountId: string | null } | null>(null)
  useEffect(() => {
    if (sessionId === undefined || rowId === undefined) {
      return
    }
    let cancelled = false
    const settle = (accountId: string | null): void => {
      if (!cancelled) {
        setAnswer({ rowId, accountId })
      }
    }
    void readLocalFailureLaunchedAccountId(sessionId, rowId).then(settle, () => settle(null))
    return () => {
      cancelled = true
    }
  }, [sessionId, rowId])
  return answer && answer.rowId === rowId ? answer.accountId : undefined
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
  const recordedId = useFailedTurnAccountId(chat?.sessionId, chat && row.rowId)
  const accountId = useAppStoreKey('settings', (settings) =>
    launchedManagedSignInAccountId(settings, agent, recordedId ?? null)
  )
  const selectedId = useAppStoreKey('settings', (settings) =>
    activeManagedSignInAccountId(settings, { agent, account: 'managed', target: LOCAL })
  )
  const label = useAppStoreKey('settings', (settings) =>
    activeSignInAccountLabel({ settings, rateLimits: {} }, { agent, target: LOCAL }, accountId)
  )
  const selectedLabel = useAppStoreKey('settings', (settings) =>
    activeSignInAccountLabel({ settings, rateLimits: {} }, { agent, target: LOCAL }, selectedId)
  )
  const signIn = useManagedAccountSignIn(agent, accountId, chat?.failure, chat?.failureRows ?? 0)
  const systemLabel = cliLoginLabel(agent, t)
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
  if (recordedId === undefined) {
    return undefined
  }
  if (!accountId) {
    return { ...setup, signInAccountLabel: undefined, switchedToSignInAccount: false }
  }
  return {
    ...setup,
    signIn,
    signInAccountLabel: label,
    ...(accountId === selectedId
      ? {}
      : {
          nextAccountLabel: selectedId ? selectedLabel : systemLabel,
          switchedToSignInAccount: false
        })
  }
}

export function useKeptSignIn(input: NativeChatHostSetupInput) {
  const latest =
    input.agent === 'claude' && input.hasSignInNotice
      ? input.journalItems.findLast((item) => item.body.kind === 'status' && item.body.failure)
      : undefined
  const kept = latest?.body.kind === 'status' && latest.body.failure?.keptAccount === 'signed_out'
  const saved = useFailedTurnAccountId(
    input.sessionId,
    kept && input.target.kind === 'local' ? latest.itemId : undefined
  )
  return { kept, saved, itemId: kept ? latest.itemId : undefined }
}
