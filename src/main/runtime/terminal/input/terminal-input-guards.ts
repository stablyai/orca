import { selectFreshExplicitAgentStatus } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { getDisplayPromptLifecycle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { OpenAgentEditors } from '../wait/open-agent-editors'
import { TerminalInputHolds } from '../wait/terminal-input-holds'
import { WaitBlockedChecks } from '../wait/wait-blocked-checks'
import { AgentPromptLifecycles } from './agent-prompt-lifecycles'
import type { TerminalInputDeps } from './terminal-input-contract'
import { isAgentQuestionUnanswered } from './terminal-person-hold'
import { UnsentComposerText } from './unsent-composer-text'

/** What keeps Orca from typing into a terminal: a question on screen, someone's unsent text, a hold. */
export function createTerminalInputGuards({
  records,
  ptyHost,
  output,
  screens,
  agents,
  mail,
  workers
}: TerminalInputDeps) {
  const agentPromptLifecycles = new AgentPromptLifecycles({
    getTitleDisplayClear: (ptyId) => records.terminalTitles.displayClear(ptyId),
    classifyTitle: (ptyId, rawTitle) => output.classifyPtyTitleStatus(ptyId, rawTitle)
  })

  const waitBlockedChecks = new WaitBlockedChecks({
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getLeaves: (ptyId) => records.getLeavesForPty(ptyId),
    recordPermissionObservation: (ptyId) => agentPromptLifecycles.recordPermissionObservation(ptyId)
  })

  const unsentComposerText = new UnsentComposerText(
    {
      hasModel: (ptyId) => screens.headlessTerminals.has(ptyId),
      prefersProvider: (ptyId) => screens.prefersProviderSnapshot(ptyId),
      getOutputSequence: (ptyId) => output.getPtyOutputSequence(ptyId),
      getPaneAgent: (ptyId) => agents.getPaneTerminalAgent(ptyId),
      getLastDrivingInputAt: (ptyId) => records.terminalRunFacts.readLastDrivingInputAt(ptyId)
    },
    screens.terminalScreens,
    screens.trustedScreens,
    agents.antigravityMailGuard
  )

  const terminalInputHolds = new TerminalInputHolds(
    {
      getRecipientAgent: (ptyId) => mail().mailForeground.getRecipientAgent(ptyId),
      hasOpenApproval: (paneKey) => workers().hasOpenApproval(paneKey),
      getRespawnedAt: (ptyId) => agentPromptLifecycles.explicitStatusFloor(ptyId),
      getLastAgentStatus: (ptyId) => records.ptysById.get(ptyId)?.lastAgentStatus ?? null,
      readOutputClockAt: (ptyId) => agents.reattachedAgentStatus.readOutputClockAt(ptyId),
      editors: new OpenAgentEditors({
        getPty: (ptyId) => records.ptysById.get(ptyId),
        getPtyController: () => ptyHost.ptyController,
        getOutputSequence: (ptyId) => output.getPtyOutputSequence(ptyId),
        lookInFront: (ptyId, seen) => agents.readLaunchedAgentForeground(ptyId, null, seen)
      })
    },
    records.ptyPaneKeys,
    agents.ptyHookRows,
    screens.terminalScreens,
    screens.trustedScreens,
    agents.antigravityMailGuard,
    records.terminalRunFacts
  )

  records.terminalRunFacts.questionOpenedAt = (ptyId) => {
    const pty = records.ptysById.get(ptyId)
    const join = agents.ptyHookRows.read(ptyId)
    const hook = join && selectFreshExplicitAgentStatus(join, { ignoreStaleness: true })
    const title = getDisplayPromptLifecycle(
      agentPromptLifecycles.get(ptyId),
      records.terminalTitles.displayClear(ptyId)
    )
    const agent = agents.getPaneAgentForTuiIdle(ptyId)
    if (hook?.status === 'permission' && isAgentQuestionUnanswered({ agent, hook, pty, title })) {
      return hook.updatedAt
    }
    return pty?.lastAgentStatusObservedLive && pty.lastAgentStatus === 'permission'
      ? pty.lastAgentStatusStartedAtEpochMs
      : null
  }

  return { agentPromptLifecycles, waitBlockedChecks, unsentComposerText, terminalInputHolds }
}
