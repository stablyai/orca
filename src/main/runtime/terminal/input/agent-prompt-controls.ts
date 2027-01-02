import type { ReadTerminalWaitPermissionInputs } from '../wait/terminal-wait-permission-inputs'
import type { TerminalInputHolds } from '../wait/terminal-input-holds'
import { isAntigravityOscWaitClearedByScreen } from '../wait/antigravity-mail-screen-guard'
import { AgentPromptActivities } from './agent-prompt-activities'
import type { AgentPromptLifecycles } from './agent-prompt-lifecycles'
import { AgentPromptPermissionGuards } from './agent-prompt-permission-guards'
import { type AgentPromptBinding, AgentPromptReceipts } from './agent-prompt-receipts'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import { AgentPromptSubmitHolds } from './agent-prompt-submit-holds'
import { AgentPromptWritability } from './agent-prompt-writability'
import { readAgentSubmitInput } from './agent-submit-input'
import { HeldAgentPromptRetries } from './held-agent-prompt-retries'
import { HeldPromptDrafts } from './held-prompt-drafts'
import type { TerminalInputDeps } from './terminal-input-contract'
import { WindowsAntigravityPromptFileTracker } from './windows-antigravity-prompt-file-tracker'

/** What a prompt write asks before each of its keys, and what credits its turn afterwards. */
export function createAgentPromptControls(
  { host, records, ptyHost, output, screens, agents, mail }: TerminalInputDeps,
  lifecycles: AgentPromptLifecycles,
  inputHolds: TerminalInputHolds,
  readInputs: ReadTerminalWaitPermissionInputs
) {
  const getPty = (ptyId: string) => records.ptysById.get(ptyId)
  const getPtyAgent = (ptyId: string) => agents.getPtyAgent(ptyId)
  const getPaneAgent = (ptyId: string) => agents.getPaneTerminalAgent(ptyId)
  const getOutputSequence = (ptyId: string) => output.getPtyOutputSequence(ptyId)
  const getLifecycleGeneration = (ptyId: string) => records.ptyGenerations.of(ptyId)
  const prefersProvider = (ptyId: string) => screens.prefersProviderSnapshot(ptyId)
  const readWaitScreen = (ptyId: string) => screens.terminalScreens.readForWait(ptyId)
  const assertHandleTargetsPty = (handle: string, ptyId: string) =>
    records.assertLiveTerminalHandleTargetsPty(handle, ptyId)

  const activities = new AgentPromptActivities(
    {
      assertHandleTargetsPty,
      getPty,
      getOutputSequence,
      getLifecycleGeneration,
      getFreshStatus: (handle, ptyId) => agents.getFreshExplicitAgentStatusForPty(handle, ptyId),
      getTitleDisplayClear: (ptyId) => records.terminalTitles.displayClear(ptyId),
      readInputs,
      readWaitText: (handle, ptyId) =>
        agents.getTerminalAgentStatusSnapshot(handle, ptyId).waitText,
      suppressesAntigravityOscPermission: (handle, ptyId) =>
        agents.getPaneAgentForTuiIdle(ptyId) === 'antigravity' &&
        isAntigravityOscWaitClearedByScreen({
          pty: getPty(ptyId),
          hookJoin: agents.ptyHookRows.read(ptyId, handle),
          respawnedAt: lifecycles.explicitStatusFloor(ptyId),
          screenLines: screens.trustedScreens.read(ptyId)?.lines,
          allowOccupiedComposer: true
        }),
      lacksAntigravityScreen: (ptyId) =>
        agents.getPaneAgentForTuiIdle(ptyId) === 'antigravity' &&
        screens.trustedScreens.read(ptyId) === null
    },
    lifecycles
  )
  const readActivity = (...args: Parameters<AgentPromptActivities['read']>) =>
    activities.read(...args)

  const correlation = new AgentPromptRequestCorrelation()
  const receipts = new AgentPromptReceipts({
    correlation,
    getBinding: readBinding,
    getActivity: readActivity,
    getExplicitStatus: (handle, ptyId) =>
      agents.getFreshExplicitAgentStatusForHandle(handle, ptyId),
    getPty
  })

  const writability = new AgentPromptWritability({
    getLifecycleGeneration,
    assertHandleTargetsPty,
    getPty,
    isStopRequested: (ptyId) => ptyHost.isPtyStopRequested(ptyId),
    getBinding: readBinding
  })

  const heldDrafts = new HeldPromptDrafts(
    { getPaneAgent, getPtyAgent, prefersProvider, readWaitScreen },
    screens.terminalScreens,
    agents.antigravityMailGuard
  )

  const heldRetries = new HeldAgentPromptRetries(
    {
      getPtyAgent,
      getActivity: readActivity,
      isEarlierPromptTurn: (...args) => correlation.isEarlierPromptTurn(...args),
      isStopRequested: (ptyId) => ptyHost.isPtyStopRequested(ptyId),
      blocksMail: (ptyId) => inputHolds.blocksMail(ptyId),
      getLifecycleSignal: (ptyId) => records.ptyGenerations.signal(ptyId),
      assertForegroundBeforeEnter: (ptyId) => mail().mailForeground.assertBeforeEnter(ptyId),
      readSubmitInput: (ptyId) => readAgentSubmitInput({ host, records, agents }, ptyId),
      getController: () => ptyHost.ptyController
    },
    writability,
    heldDrafts
  )

  const permissionGuards = new AgentPromptPermissionGuards(
    {
      catchUpRestoringScreen: (ptyId) =>
        screens.isHydrating(ptyId) ? screens.trustedScreens.catchUp(ptyId) : null,
      getActivity: readActivity,
      getModel: (ptyId) => screens.headlessTerminals.get(ptyId),
      getOutputSequence,
      readWaitScreen,
      getRecipientAgent: (ptyId) => mail().mailForeground.getRecipientAgent(ptyId),
      readReportedDraft: (ptyId, agent) => inputHolds.readReportedDraft(ptyId, agent),
      readEditorOpen: (ptyId) => inputHolds.readEditorOpen(ptyId),
      readInputCovered: (ptyId) => inputHolds.readInputCovered(ptyId),
      hasMailFlight: (ptyId) => mail().orchestrationMailboxPointerDelivery.hasFlight(ptyId)
    },
    screens.terminalScreens,
    records.terminalRunFacts,
    heldDrafts
  )

  const submitHolds = new AgentPromptSubmitHolds(
    {
      getActivity: readActivity,
      readWaitScreen,
      getPaneAgent,
      getPtyAgent,
      prefersProvider,
      getOutputSequence
    },
    screens.terminalScreens,
    records.terminalRunFacts
  )

  function readBinding(handle: string): AgentPromptBinding {
    const live = records.getLivePtyForHandle(handle)
    const ptyId = live?.pty.ptyId ?? records.getLiveLeafForHandle(handle).leaf.ptyId
    if (!ptyId) {
      throw new Error('terminal_not_writable')
    }
    const generation = getLifecycleGeneration(ptyId)
    const incarnationId = live?.pty.incarnationId ?? getPty(ptyId)?.incarnationId
    return {
      ptyId,
      processIncarnation: incarnationId ?? `${host.runtimeId}:${ptyId}:${generation}`,
      generation
    }
  }

  return {
    readActivity,
    readBinding,
    correlation,
    receipts,
    writability,
    heldDrafts,
    heldRetries,
    permissionGuards,
    submitHolds,
    promptFiles: new WindowsAntigravityPromptFileTracker()
  }
}

export type AgentPromptControls = ReturnType<typeof createAgentPromptControls>
