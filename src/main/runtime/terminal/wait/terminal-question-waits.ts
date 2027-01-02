import type { TerminalInputDeps } from '../input/terminal-input-contract'
import { InteractiveWaitEvidence } from './interactive-wait-evidence'
import { TerminalInteractiveWaits } from './terminal-interactive-wait'
import type { ReadTerminalWaitPermissionInputs } from './terminal-wait-permission-inputs'

/** Finds the question an agent is stopped on, from its hooks, its title and its screen. */
export function createTerminalQuestionWaits(
  { output, screens, agents }: TerminalInputDeps,
  readInputs: ReadTerminalWaitPermissionInputs
): TerminalInteractiveWaits {
  const evidence = new InteractiveWaitEvidence(
    {
      getPtyId: (handle) => agents.getTerminalAgentStatusPtyId(handle),
      getPaneAgent: (ptyId) => agents.getPaneAgentForTuiIdle(ptyId),
      getModel: (ptyId) => screens.headlessTerminals.get(ptyId),
      getOutputSequence: (ptyId) => output.getPtyOutputSequence(ptyId),
      readWaitScreen: (ptyId) => screens.terminalScreens.readForWait(ptyId),
      readInputs,
      getFreshStatus: (handle, ptyId) => agents.getFreshExplicitAgentStatusForHandle(handle, ptyId),
      identifyUnowned: (ptyId, needsIdentity) =>
        agents.ptyForegroundAgent.identifyUnowned(ptyId, needsIdentity)
    },
    screens.terminalScreens
  )
  return new TerminalInteractiveWaits({
    getPtyId: (handle) => agents.getTerminalAgentStatusPtyId(handle),
    readEvidence: (handle, ptyId) => evidence.read(handle, ptyId),
    getAgentStatus: (handle) => agents.getTerminalAgentStatus(handle)
  })
}
