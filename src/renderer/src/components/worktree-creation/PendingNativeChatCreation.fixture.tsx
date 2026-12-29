import { defineFixture } from '../../component-fixtures/component-fixture'
import type { PendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import PendingNativeChatCreation from './PendingNativeChatCreation'

const CREATION_ID = 'fixture-creation'

function frame(agent: TuiAgent, patch: Partial<PendingWorktreeCreation> = {}) {
  const entry: PendingWorktreeCreation = {
    creationId: CREATION_ID,
    phase: 'creating',
    status: 'creating',
    startedAt: Date.now() - 4_000,
    indeterminate: false,
    loaderVisible: true,
    request: {
      repoId: 'fixture-repo',
      name: 'ui-fixes',
      setupDecision: 'inherit',
      agent,
      agentLaunchRoute: 'structured-native-chat',
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null,
      suppressTerminalFocusOnCompletion: true
    },
    ...patch
  }
  return defineFixture({
    width: 720,
    store: { pendingWorktreeCreations: { [CREATION_ID]: entry } },
    render: () => (
      <div className="relative h-[420px]">
        <PendingNativeChatCreation creationId={CREATION_ID} />
      </div>
    )
  })
}

export const antigravityCreatingWorktree = frame('antigravity')

export const deepSeekCheckingOut = frame('dsh', {
  checkoutProgress: { percent: 62, completed: 1_240, total: 2_000 }
})

export const runtimeHostSettingUp = frame('codex', { indeterminate: true })

export const openingChat = frame('claude', {
  chatInputHandedOff: true,
  chatHandedOffAt: Date.now() - 1_000
})

export const setupDecisionRequired = frame('claude', {
  status: 'error',
  error: 'Setup decision required for this repository',
  heldChatMessage: 'Fix the login redirect'
})
