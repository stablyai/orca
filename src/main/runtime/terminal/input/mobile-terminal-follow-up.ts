import {
  isTerminalForegroundObservation,
  type ForegroundWriteGuard
} from '../../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import { recognizeAgentProcess } from '../../../../shared/agent-status/process/agent-process-recognition'
import { OrcaRuntimeWithCreateAgentPromptRenderGate } from './terminal-agent-prompt-render'
import { readTerminalComposerTypedText } from '../../../../shared/terminal/input/terminal-composer-draft'
import { isPtyActivelyTyping } from '../wait/terminal-delivery-hold'
import { isCurrentCommandReport, isShellInFront } from './terminal-command-paint-record'
import { selectLatestAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { wrapTerminalBracketedPasteText } from '../../../../shared/terminal/input/terminal-bracketed-paste-text'
import type { TerminalFollowUpTarget } from '../../../../shared/rpc-contract/terminal/terminal-handle-params'

export abstract class OrcaRuntimeWithMobileFollowUp extends OrcaRuntimeWithCreateAgentPromptRenderGate {
  async mobileFollowUpState(handle: string, target: TerminalFollowUpTarget) {
    const state = await this.inspectMobileFollowUp(handle, target)
    return typeof state === 'string' ? state : 'ready'
  }

  private async inspectMobileFollowUp(
    handle: string,
    target: TerminalFollowUpTarget
  ): Promise<'blocked' | 'draft' | 'unavailable' | ForegroundWriteGuard> {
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
    const inspection = await this.ptyController?.inspectProcess?.(ptyId, {
      foregroundOnly: true,
      expectedIncarnationId: target.incarnationId
    })
    const foreground = inspection?.foregroundObservation
    if (
      !isTerminalForegroundObservation(foreground) ||
      foreground.verdict !== 'observed' ||
      foreground.ptyId !== ptyId ||
      foreground.ptyIncarnationId !== target.incarnationId ||
      foreground.foregroundKind !== 'non-shell' ||
      !foreground.foregroundPgid ||
      !foreground.foregroundLeader ||
      !foreground.processName ||
      recognizeAgentProcess(foreground.processName)?.agent !== target.agent ||
      foreground.guardedInput === undefined
    ) {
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
    if (typed || isPtyActivelyTyping(this.terminalRunFacts, ptyId)) {
      return 'draft'
    }
    const {
      authorityGeneration,
      ptyIncarnationId,
      foregroundPgid,
      foregroundLeader,
      processName,
      guardedInput
    } = foreground
    return {
      authorityGeneration,
      ptyIncarnationId,
      foregroundPgid,
      foregroundLeader,
      processName,
      guardedInput
    }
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
          guardForeground: async (id, bytes) => {
            const guard = await this.inspectMobileFollowUp(handle, target)
            if (
              id !== ptyId ||
              bytes !== text ||
              typeof guard === 'string' ||
              signal?.aborted ||
              revision !== this.terminalRunFacts.readTypedInputRevision(ptyId)
            ) {
              throw new Error('terminal_guard_not_writable')
            }
            return guard
          }
        }
      )
    })
  }
}
