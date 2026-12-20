import { OrcaRuntimeWithCreateAgentPromptRenderGate } from './terminal-agent-prompt-render'
import { readTerminalComposerTypedText } from '../../../../shared/terminal/input/terminal-composer-draft'
import { isPtyActivelyTyping } from '../wait/terminal-delivery-hold'
import { isCurrentCommandReport, isShellInFront } from './terminal-command-paint-record'
import { selectLatestAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { wrapTerminalBracketedPasteText } from '../../../../shared/terminal/input/terminal-bracketed-paste-text'
import type { TerminalFollowUpTarget } from '../../../../shared/rpc-contract/terminal/terminal-handle-params'

export abstract class OrcaRuntimeWithMobileFollowUp extends OrcaRuntimeWithCreateAgentPromptRenderGate {
  async mobileFollowUpState(handle: string, target: TerminalFollowUpTarget) {
    const { ptyId, processIncarnation } = this.getTerminalPromptRequestBinding(handle)
    if (
      processIncarnation !== target.incarnationId ||
      this.getPtyWriteHostPlatform(ptyId) === 'win32'
    ) {
      return 'unavailable'
    }
    const status = await this.getTerminalAgentStatus(handle)
    if (status.status === 'permission' || (await this.isTerminalAgentApprovalUnseen(handle))) {
      return 'blocked'
    }
    const foreground = await this.readCommandMarkForeground(ptyId, target.agent)
    if (foreground !== 'agent') {
      return 'unavailable'
    }
    const pty = this.ptysById.get(ptyId)
    const paneKey = this.getPaneKeyForTerminalHandle(handle)
    const row = selectLatestAgentStatusRow({
      handles: new Set([handle, ...this.getExistingTerminalHandlesForPtyId(ptyId)]),
      paneKey,
      hookRows: this.publicPaneStatusFn?.(paneKey ?? '', handle) ?? []
    })
    if (
      !pty?.connected ||
      pty.incarnationId !== target.incarnationId ||
      this.getTerminalPromptRequestBinding(handle).ptyId !== ptyId ||
      this.isPtyStopRequested(ptyId) ||
      isShellInFront(pty) ||
      !status.isRunningAgent ||
      !row ||
      row.agentType !== target.agent ||
      row.providerSession?.id !== target.sessionId ||
      row.restoredUnconfirmed ||
      row.paneSleep ||
      row.structuredHost ||
      row.executionHost === 'shared' ||
      !isCurrentCommandReport(pty, row.evidenceObservedAt ?? row.receivedAt)
    ) {
      return 'unavailable'
    }
    if (
      this.ptyController?.hasPendingHeldInput?.(ptyId) !== false ||
      this.getDriver(ptyId).kind === 'mobile' ||
      this.isPtyAwaitingUserInput(ptyId) ||
      row.state === 'blocked' ||
      row.state === 'waiting'
    ) {
      return 'blocked'
    }
    const typed = readTerminalComposerTypedText(this.readCaughtUpCursor(ptyId), target.agent)
    if (typed === null || this.headlessTerminals.get(ptyId)?.emulator.isSynchronizedOutput) {
      return 'unavailable'
    }
    return typed || isPtyActivelyTyping(this.terminalRunFacts, ptyId) ? 'draft' : 'ready'
  }

  async sendMobileFollowUp(
    handle: string,
    target: TerminalFollowUpTarget,
    message: string,
    signal?: AbortSignal
  ) {
    const { ptyId, generation } = this.getTerminalPromptRequestBinding(handle)
    // One bounded PTY write keeps desktop keystrokes out of the gap between paste and Enter.
    const text = `${wrapTerminalBracketedPasteText(message)}\r`
    return this.serializeAgentPromptSubmission(ptyId, generation, signal, async () => {
      const revision = this.terminalRunFacts.readTypedInputRevision(ptyId)
      return this.sendTerminal(
        handle,
        { text },
        {
          inputKind: 'driving',
          inputSource: 'mobile',
          liveOnly: true,
          requireWriteSettlement: true,
          signal,
          beforeWrite: async (id, bytes) => {
            if (
              id !== ptyId ||
              bytes !== text ||
              (await this.mobileFollowUpState(handle, target)) !== 'ready'
            ) {
              throw new Error('terminal_guard_not_writable')
            }
          },
          reserveWrite: () => {
            // Synchronous with provider handoff. Never queue an approved send behind a window move.
            if (
              signal?.aborted ||
              revision !== this.terminalRunFacts.readTypedInputRevision(ptyId) ||
              this.ptyController?.hasPendingHeldInput?.(ptyId) !== false
            ) {
              throw new Error('terminal_guard_not_writable')
            }
          }
        }
      )
    })
  }
}
