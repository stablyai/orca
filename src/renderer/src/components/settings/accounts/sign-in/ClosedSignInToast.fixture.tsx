import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../../../../../shared/agent-accounts/claude/claude-sign-in-link'
import { Toaster } from '../../../ui/sonner'
import {
  createClaudeAccountActionRunner,
  createCodexAccountActionRunner
} from '../accounts-pane-account-actions'

function Stage(): React.JSX.Element {
  return (
    <>
      <div className="h-[220px]" />
      <Toaster
        expand
        closeButton
        visibleToasts={2}
        toastOptions={{ className: 'font-sans text-sm' }}
      />
    </>
  )
}

async function waitForToasts(frame: HTMLElement, count: number): Promise<void> {
  const deadline = performance.now() + 3000
  while (
    frame.ownerDocument.querySelectorAll('[data-sonner-toast][data-mounted="true"]').length < count
  ) {
    if (performance.now() > deadline) {
      throw new Error('The toasts never appeared')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const toaster = frame.ownerDocument.querySelector<HTMLElement>('[data-sonner-toaster]')
  if (toaster) {
    Object.assign(toaster.style, {
      position: 'absolute',
      top: '196px',
      left: '16px',
      right: 'auto',
      bottom: 'auto'
    })
  }
  await new Promise((resolve) => setTimeout(resolve, 400))
}

export const closedEarly = defineFixture({
  width: 440,
  render: () => <Stage />,
  interact: async (frame) => {
    const runCodex = createCodexAccountActionRunner({
      settings: getDefaultSettings('/tmp'),
      accountOwner: { kind: 'local' },
      accountRuntime: { runtime: 'host', label: 'This device' },
      isRemoteAccountScope: false,
      codexAccounts: { accounts: [], activeAccountId: null },
      setCodexAccounts: () => {},
      setCodexAccountsLoaded: () => {},
      setCodexAction: () => {},
      fetchSettings: async () => {},
      recordFeatureInteraction: () => {},
      isCurrentAccountOwner: () => true
    })
    const runClaude = createClaudeAccountActionRunner({
      accountOwner: { kind: 'local' },
      accountRuntime: { runtime: 'host', label: 'This device' },
      isRemoteAccountScope: false,
      claudeAccounts: { accounts: [], activeAccountId: null },
      setClaudeAccounts: () => {},
      setClaudeAction: () => {},
      fetchSettings: async () => {},
      recordFeatureInteraction: () => {},
      isCurrentAccountOwner: () => true
    })
    await runCodex('adding', () => Promise.reject(new Error(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE)))
    await runClaude('adding', () => Promise.reject(new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)))
    await waitForToasts(frame, 2)
  }
})
