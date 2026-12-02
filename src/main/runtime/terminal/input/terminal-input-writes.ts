import type { AgentPromptActivity } from './agent-prompt-submission-verification'
import { OrcaRuntimeWithAgentPromptRequestCorrelation } from './orca-runtime-agent-prompt-request-correlation'
import { createTerminalInputReservation } from './terminal-input-admission'
import type { RuntimeTerminalWriteOptions } from './runtime-terminal-writer'
import type { WriteSettlement } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { resolvePtyWriteHostPlatform } from './pty-write-host-platform'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'

export abstract class OrcaRuntimeWithTerminalInputWrites extends OrcaRuntimeWithAgentPromptRequestCorrelation {
  protected writeTerminalAction(
    ptyId: string,
    action: { text?: string; enter?: boolean; interrupt?: boolean },
    payload: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    return this.terminalWriter.writeAction(ptyId, action, payload, {
      ...options,
      reserveWrite: createTerminalInputReservation(this, options.inputSource, options.reserveWrite)
    })
  }

  protected writeTerminalInputChunks(
    ptyId: string,
    text: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    return this.terminalWriter.writeChunks(ptyId, text, {
      ...options,
      reserveWrite: createTerminalInputReservation(this, options.inputSource, options.reserveWrite)
    })
  }

  protected getPtyWriteHostPlatform(ptyId: string): NodeJS.Platform {
    return resolvePtyWriteHostPlatform(this.ptysById.get(ptyId))
  }

  protected getPtyAgent(ptyId: string): TerminalAgent | null {
    const pty = this.ptysById.get(ptyId)
    return pty?.launchAgent ?? pty?.foregroundAgent ?? null
  }

  protected isAgentPromptPermissionBlocked(
    baseline: AgentPromptActivity,
    current: AgentPromptActivity
  ): boolean {
    return (
      current.status === 'permission' || current.permissionSequence > baseline.permissionSequence
    )
  }

  protected assertAgentPromptPermissionSafe(
    baseline: AgentPromptActivity,
    current: AgentPromptActivity
  ): void {
    if (this.isAgentPromptPermissionBlocked(baseline, current)) {
      throw new Error('agent_prompt_blocked')
    }
  }

  protected assertAgentPromptGeneration(ptyId: string, expected: number): void {
    if (this.getPtyLifecycleGeneration(ptyId) !== expected) {
      throw new Error('terminal_handle_stale')
    }
  }
}
