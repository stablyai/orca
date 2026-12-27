import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { isTerminalForegroundObservation } from '../../../../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import type { AgentPtyOwnership } from './agent-pty-ownership'

/** Only a fresh foreground-group read showing nothing but a shell proves the agent exited; anything else submits. */
export async function shellReplacedAgentInPty(ptyId: string): Promise<boolean> {
  // Why: remote runtimes ignore foregroundOnly and would pay a full remote inspection for no evidence.
  if (isRemoteRuntimePtyId(ptyId)) {
    return false
  }
  try {
    const { foregroundObservation: observation } = await inspectRuntimeTerminalProcess(ptyId, {
      foregroundOnly: true
    })
    return observation?.verdict === 'observed' && observation.foregroundKind === 'shell'
  } catch {
    return false
  }
}

export type RendererPtyForegroundVerdict = 'non-shell' | 'shell' | 'unknown'

/** Fresh foreground-group read: returns 'non-shell', 'shell', or 'unknown' on remote, unverifiable, or error. */
export async function observeAgentForegroundInPty(
  ptyId: string,
  ownership?: AgentPtyOwnership
): Promise<RendererPtyForegroundVerdict> {
  // Why: remote runtimes do not expose foregroundOnly, so a fresh foreground group cannot be proven here.
  if (isRemoteRuntimePtyId(ptyId)) {
    return 'unknown'
  }
  try {
    const { foregroundObservation: observation } = await inspectRuntimeTerminalProcess(ptyId, {
      foregroundOnly: true
    })
    if (
      !isTerminalForegroundObservation(observation) ||
      observation.ptyId !== ptyId ||
      observation.verdict !== 'observed'
    ) {
      return 'unknown'
    }
    if (observation.foregroundKind === 'shell') {
      return 'shell'
    }
    if (ownership && !ownership.acceptsObservation(ptyId, observation)) {
      return 'unknown'
    }
    return 'non-shell'
  } catch {
    return 'unknown'
  }
}
