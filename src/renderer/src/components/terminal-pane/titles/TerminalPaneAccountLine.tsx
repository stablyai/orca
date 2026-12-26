import { useMemo } from 'react'
import { toast } from 'sonner'
import { KeptAccountWords } from '@/components/native-chat/host-access/NativeChatKeptAccountDock'
import {
  offersKeptAccounts,
  useKeptPaneAccount
} from '@/components/native-chat/host-access/use-kept-chat-account'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { useAgentStatusSelector } from '@/runtime/agent-status/use-agent-status'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { errorMessage } from '../../../../../shared/errors/error-message'
import {
  isKeptResumeFailure,
  isResumeAccountFailure
} from '../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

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
  const { account, answered, starting, start } = useKeptPaneAccount({
    target,
    pane,
    asked: failures,
    onError: (error) => {
      // The terminal's own notice already says why its start was refused.
      if (!isResumeAccountFailure(errorMessage(error))) {
        toast.error(errorMessage(error))
      }
    }
  })
  if (account) {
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
          onUse={start}
        />
      </div>
    )
  }
  // Nothing to offer here any more: the terminal still says why it did not start.
  return answered && isKeptResumeFailure(refusal) && !starting ? (
    <p data-kept-account="" className="truncate font-normal" title={refusal}>
      {refusal}
    </p>
  ) : null
}
