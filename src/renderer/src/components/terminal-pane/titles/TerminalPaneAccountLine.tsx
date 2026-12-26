import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { KeptAccountWords } from '@/components/native-chat/host-access/NativeChatKeptAccountDock'
import {
  offersKeptAccounts,
  useKeptAccountAnswer
} from '@/components/native-chat/host-access/use-kept-chat-account'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { runWithFinally } from '@/lib/run-with-finally'
import { useAgentStatusSelector } from '@/runtime/agent-status/use-agent-status'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type { KeptChatAccount } from '../../../../../shared/rpc-contract/accounts/account-rpc-results'
import {
  isKeptResumeFailure,
  isResumeAccountFailure
} from '../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const START_TIMEOUT_MS = 60_000

// A workspace never changes its computer, so this needs no listener.
const readEnvironmentId = (worktreeId: string): string | null =>
  runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), worktreeId)

/** When a running Claude said it could not log in, on the message it could not answer. */
const loginFailedAt = (entry: AgentStatusEntry | undefined): number | undefined =>
  entry?.agentType === 'claude' &&
  entry.mainAgent?.outcome === 'failure' &&
  entry.mainAgent.failure?.error === 'authentication_failed'
    ? (entry.mainAgent.stateStartedAt ?? entry.stateStartedAt)
    : undefined

/** Words that would be cut leave their place to the button; the icon then says them on hover. */
function dropCutWords(line: HTMLElement | null): (() => void) | undefined {
  const bar = line?.closest<HTMLElement>('.pane-title-bar')
  const words = line?.querySelector<HTMLElement>('[data-kept-account-text]')
  const icon = line?.querySelector<HTMLElement>('[data-kept-account-icon]')
  if (!line || !bar || !words || !icon) {
    return undefined
  }
  const measure = (): void => {
    line.removeAttribute('data-icon-only')
    const end = line.lastElementChild?.getBoundingClientRect().right ?? 0
    const cut = end > line.getBoundingClientRect().right + 0.05
    line.toggleAttribute('data-icon-only', cut)
    icon.title = cut ? (words.textContent ?? '') : ''
  }
  measure()
  return observeElementResize(bar, measure)
}

type Pane = { paneKey: string; worktreeId: string }

/** In the title bar while the account this terminal's Claude conversation kept is gone or signed out. */
export function TerminalPaneAccountLine({
  visible,
  ...pane
}: Pane & { visible: boolean }): React.JSX.Element | null {
  return visible ? <VisiblePaneAccountLine {...pane} /> : null
}

function VisiblePaneAccountLine(pane: Pane): React.JSX.Element | null {
  const environmentId = readEnvironmentId(pane.worktreeId)
  const target = useMemo<RuntimeClientTarget>(
    () => (environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }),
    [environmentId]
  )
  return offersKeptAccounts(target) ? <StuckAccountLine {...pane} target={target} /> : null
}

type Line = Pane & { target: RuntimeClientTarget }

function StuckAccountLine({ paneKey, worktreeId, target }: Line): React.JSX.Element | null {
  // Main started nothing for one of these reasons, and publishes it on the pane.
  const refusal = useAppStoreEntry('terminalPaneStartsByPaneKey', paneKey, (start) =>
    start?.status === 'failed' && isResumeAccountFailure(start.reason) ? start.reason : undefined
  )
  const failedAt = useAgentStatusSelector(paneKey, loginFailedAt)
  return refusal !== undefined || failedAt !== undefined ? (
    <AccountLine
      key={paneKey}
      paneKey={paneKey}
      worktreeId={worktreeId}
      target={target}
      refusal={refusal}
      failures={refusal ?? String(failedAt)}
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
  const start = ({ conversationId, accountId }: KeptChatAccount): void => {
    if (conversationId === undefined) {
      return
    }
    setStarting(true)
    void runWithFinally(
      () =>
        callRuntimeRpc(
          target,
          'accounts.useAccount',
          { ...pane, conversationId, accountId },
          { timeoutMs: START_TIMEOUT_MS }
        ),
      () => {
        setStarting(false)
        setAttempt((count) => count + 1)
      }
    ).catch((error: unknown) => {
      // The terminal's own notice already says why its start was refused.
      if (!isResumeAccountFailure(errorMessage(error))) {
        toast.error(errorMessage(error))
      }
    })
  }
  const startRef = useRef(start)
  useEffect(() => {
    startRef.current = start
  })
  // The one start nobody presses: this terminal's own account was signed out here and is back.
  const signedOut = useRef<KeptChatAccount>(undefined)
  useEffect(() => {
    if (account?.state !== 'signed_in') {
      signedOut.current = account?.state === 'signed_out' ? account : undefined
      return
    }
    const { conversationId, accountId } = signedOut.current ?? {}
    signedOut.current = undefined
    if (conversationId === account.conversationId && accountId === account.accountId) {
      startRef.current(account)
    }
  }, [account])
  if (account && account.state !== 'signed_in') {
    return (
      <div
        key={`${account.state}:${account.label}`}
        ref={dropCutWords}
        role="status"
        data-kept-account=""
        className="flex items-center gap-1.5 font-normal whitespace-nowrap"
      >
        <KeptAccountWords
          account={account}
          target={target}
          place="terminal"
          busy={starting}
          onUse={() => start(account)}
        />
      </div>
    )
  }
  // Nothing to offer here any more: the terminal still says why it did not start.
  return answer && isKeptResumeFailure(refusal) && !starting ? (
    <p data-kept-account="" className="truncate font-normal" title={refusal}>
      {refusal}
    </p>
  ) : null
}
