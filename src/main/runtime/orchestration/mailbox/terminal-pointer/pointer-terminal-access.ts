import {
  getWindowsInputRecordPasteBurstMs,
  resolveAgentPromptSubmitDelayForAgent
} from '#shared/agent-launch/startup/agent-prompt-injection'
import { isNewWorkPaused } from '#shared/settings/new-work-pause'
import { readAgentSubmitInput } from '../../../terminal/input/agent-submit-input'
import type { TerminalDeliveryRecheck } from '../../../terminal/wait/terminal-delivery-recheck'
import { reportHeldMailNotice } from '../../workers/turn-stops/held-mail-notice-report'
import type { AgentMailDeps } from '../agent-mail-contract'
import type { MailForeground } from '../routing/mail-foreground'
import type { OrchestrationPointerPty } from './mailbox-pointer-delivery-contract'
import { writeOrchestrationPointerWithSettlement } from './mailbox-pointer-pty-write'

/** How a mail notice is typed into a terminal, and what is checked again before its Enter. */
export function pointerTerminalAccess(
  deps: AgentMailDeps,
  foreground: MailForeground,
  recheck: () => TerminalDeliveryRecheck
): OrchestrationPointerPty {
  const { host, records, ptyHost, agents, input } = deps
  const paused = () => isNewWorkPaused(host.store?.getSettings?.())
  return {
    writePty: (ptyId, data) =>
      writeOrchestrationPointerWithSettlement({ ptyId, data, controller: ptyHost.ptyController }),
    readSubmitInput: (ptyId) => readAgentSubmitInput(deps, ptyId),
    getRunningTurnStart: (ptyId) => agents.getRunningAgentTurnStart(ptyId),
    onTerminalInput: (listener) => records.terminalRunFacts.onInput(listener),
    getWindowsPointerEnterDelayMs: (ptyId, pointer) => windowsEnterDelayMs(deps, ptyId, pointer),
    preparePtyScreenBeforeEnter: (ptyId, options) =>
      input.terminalInputHolds.prepareScreenBeforeEnter(ptyId, options),
    confirmForegroundBeforeEnter: (ptyId) => foreground.confirmBeforeEnter(ptyId),
    isPtyBlockedBeforeEnter: (ptyId) => paused() || input.terminalInputHolds.blocksMail(ptyId),
    verifyDeferredPointerInComposer: (ptyId, pointer) =>
      input.heldPromptDrafts.verifyDeferredMailPointer(ptyId, pointer),
    canResumeDeferredEnter: (ptyId) =>
      !paused() && input.terminalInputHolds.canResumeDeferredEnter(ptyId),
    readTypedInputRevision: (ptyId) => records.terminalRunFacts.readTypedInputRevision(ptyId),
    noteTypedNotice: (ptyId, notice) => records.terminalRunFacts.noteTypedMailNotice(ptyId, notice),
    armDeliveryRecheck: (ptyId) => recheck().arm(ptyId),
    armSubmitCheck: (handle, ptyId, pointer, isCurrent) =>
      input.heldPromptRetries.armMailNoticeSubmitCheck(handle, ptyId, pointer, isCurrent),
    reportHeldNotice: (terminal, messageIds) => {
      records.terminalRunFacts.noteHeldMailNotice(terminal.ptyId)
      reportHeldNotice(deps, terminal, messageIds)
    }
  }
}

function reportHeldNotice(
  { orchestration, records, workers }: AgentMailDeps,
  ...[terminal, messageIds]: Parameters<OrchestrationPointerPty['reportHeldNotice']>
): void {
  void reportHeldMailNotice(
    {
      getDb: () => orchestration.getExistingOrchestrationDb(),
      getProcessIncarnation: (handle) => records.getTerminalProcessIncarnation(handle),
      readScreen: (handle) => workers().unconfirmedWorkerStarts.readScreen(handle),
      reportDeps: workers().workerTurnStopReportDeps
    },
    terminal,
    messageIds
  ).catch(() => undefined)
}

/** On a Windows host a notice's Enter waits as a sent prompt's does: an input-record TUI such as
 *  Codex reads the text a key at a time and keeps an early Enter as a newline. */
function windowsEnterDelayMs(
  { agents, input }: AgentMailDeps,
  ptyId: string,
  pointer: string
): number | null {
  const platform = input.getPtyWriteHostPlatform(ptyId)
  if (platform !== 'win32') {
    return null
  }
  const agent = agents.getPtyAgent(ptyId)
  return (
    resolveAgentPromptSubmitDelayForAgent(platform, pointer, agent) +
    getWindowsInputRecordPasteBurstMs(platform, agent, pointer)
  )
}
