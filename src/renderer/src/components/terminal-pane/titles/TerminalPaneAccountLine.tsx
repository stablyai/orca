import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { KeptAccountWords } from '@/components/provider-accounts/KeptAccountWords'
import {
  useKeepsAccounts,
  useKeptAccountAnswer
} from '@/components/native-chat/host-access/use-kept-chat-account'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { runWithFinally } from '@/lib/run-with-finally'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { isKeptResumeFailure } from '../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

// Main answers once the terminal's start ended.
const START_TIMEOUT_MS = 60_000

// A workspace never changes its computer, so this needs no listener.
const readEnvironmentId = (worktreeId: string): string | null =>
  runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), worktreeId)

type Pane = { paneKey: string; worktreeId: string }

/** In the title bar while the account this terminal's Claude conversation kept is gone or signed out. */
export function TerminalPaneAccountLine({
  visible,
  ...pane
}: Pane & { visible: boolean }): React.JSX.Element | null {
  const environmentId = readEnvironmentId(pane.worktreeId)
  const target = useMemo<RuntimeClientTarget>(
    () => (environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }),
    [environmentId]
  )
  const keeps = useKeepsAccounts(target, 'claude')
  return keeps && visible ? <StuckAccountLine {...pane} target={target} /> : null
}

type Line = Pane & { target: RuntimeClientTarget }

function StuckAccountLine({ paneKey, worktreeId, target }: Line): React.JSX.Element | null {
  // Main started nothing for one of these reasons, and publishes it on the pane.
  const refusal = useAppStoreEntry('terminalPaneStartsByPaneKey', paneKey, (start) =>
    start?.status === 'failed' && isKeptResumeFailure(start.reason) ? start.reason : undefined
  )
  // A running Claude says so itself, on the message it could not answer.
  const reportedAt = useAppStoreFields(['agentStatusByPaneKey'], (state) => {
    const row = state.agentStatusByPaneKey.get(paneKey)
    return row?.agentType === 'claude' &&
      row.mainAgent?.outcome === 'failure' &&
      row.mainAgent.failure?.error === 'authentication_failed'
      ? (row.mainAgent.stateStartedAt ?? row.stateStartedAt)
      : undefined
  })
  return refusal !== undefined || reportedAt !== undefined ? (
    <AccountLine
      key={`${paneKey}:${refusal ?? ''}`}
      paneKey={paneKey}
      worktreeId={worktreeId}
      target={target}
      refusal={refusal}
      failures={refusal ?? String(reportedAt)}
    />
  ) : null
}

function AccountLine({
  paneKey,
  worktreeId,
  target,
  refusal,
  failures
}: Line & { refusal: string | undefined; failures: string }): React.JSX.Element | null {
  const pane = useMemo(
    () => ({ worktreeId, paneKey: toHostSessionPaneKey(paneKey) }),
    [worktreeId, paneKey]
  )
  const [attempt, setAttempt] = useState(0)
  const [starting, setStarting] = useState(false)
  const answer = useKeptAccountAnswer(target, pane, `${failures}:${attempt}`)
  const account = answer?.account
  const start = (accountId: string | null): void => {
    setStarting(true)
    void runWithFinally(
      () =>
        callRuntimeRpc(
          target,
          'accounts.useAccount',
          { ...pane, accountId },
          { timeoutMs: START_TIMEOUT_MS }
        ),
      () => {
        setStarting(false)
        setAttempt((count) => count + 1)
      }
    ).catch((error: unknown) => toast.error(errorMessage(error)))
  }
  const startRef = useRef(start)
  useEffect(() => {
    startRef.current = start
  })
  // Signed in again: the terminal that waited for it starts, once. Nothing is sent.
  const waited = useRef(false)
  useEffect(() => {
    if (account) {
      waited.current = true
    } else if (account === null && refusal !== undefined && waited.current) {
      waited.current = false
      startRef.current(null)
    }
  }, [account, refusal])
  if (account && (account.state === 'signed_out' || refusal !== undefined)) {
    return (
      <div
        data-kept-account=""
        className="flex min-w-0 shrink items-center gap-1.5 font-normal whitespace-nowrap"
      >
        <KeptAccountWords
          account={account}
          target={target}
          place="terminal"
          busy={starting}
          onUse={() => start(account.accountId)}
        />
      </div>
    )
  }
  // A host that cannot say more still says why nothing started.
  return answer && refusal !== undefined && !starting ? (
    <p data-kept-account="" className="min-w-0 shrink truncate font-normal" title={refusal}>
      {refusal}
    </p>
  ) : null
}
