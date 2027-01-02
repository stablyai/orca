import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess,
  type RecognizedAgentProcess
} from '#shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type {
  ForegroundReadReason,
  PaneForegroundAgentTrackerDeps
} from './pane-foreground-agent-tracker-contract'
import type { createPaneForegroundProcessReader } from './pane-foreground-process-reader'

type ProcessReader = ReturnType<typeof createPaneForegroundProcessReader>

export function recognizeForegroundRead(
  processName: string | null,
  remoteEvidenceVerdict: 'live' | 'unverifiable' | 'exited' | null
): RecognizedAgentProcess | null {
  return remoteEvidenceVerdict === 'live'
    ? recognizeAgentProcess(processName)
    : remoteEvidenceVerdict !== null
      ? null
      : recognizeAgentProcess(processName)
}

export function publishRecognizedForegroundAgent(args: {
  recognized: RecognizedAgentProcess
  reason: ForegroundReadReason
  remote: boolean
  routingTrusted: boolean
  deps: Pick<
    PaneForegroundAgentTrackerDeps,
    'publish' | 'onAgentProcessRead' | 'onVisibleForegroundSettled'
  >
}): void {
  args.deps.publish({
    agent: args.recognized.agent,
    agentEvidence: 'process-read',
    shellForeground: false,
    ...(args.routingTrusted ? { routingTrusted: true } : {})
  })
  // Why: nothing else re-derives this read in a pane without command marks.
  if (!args.remote) {
    args.deps.onAgentProcessRead(args.recognized)
  }
  if (args.reason === 'visible-pty') {
    args.deps.onVisibleForegroundSettled('agent')
  }
}

/** Confirms an unconfirmed agent read before authorizing Windows ConPTY CSI-u input bytes. */
export async function confirmDiscoveredAgentForRouting(args: {
  ptyId: string
  reason: ForegroundReadReason
  recognized: RecognizedAgentProcess
  retryDelay: number | undefined
  readProcess: ProcessReader
  isFenced: (remote: boolean, expectedIncarnationId: string | null) => boolean
  settleAborted: () => void
  scheduleRetry: (delayMs: number) => void
  markForegroundAgent: () => void
  clearAgentExpectation: () => void
  deps: Pick<
    PaneForegroundAgentTrackerDeps,
    'publish' | 'onAgentProcessRead' | 'onVisibleForegroundSettled'
  >
}): Promise<void> {
  const confirmedRead = await args.readProcess(args.ptyId, true)
  if (args.isFenced(confirmedRead.remote, confirmedRead.expectedIncarnationId)) {
    args.settleAborted()
    return
  }
  const confirmed =
    confirmedRead.remoteEvidenceVerdict === 'live'
      ? recognizeAgentProcess(confirmedRead.processName)
      : confirmedRead.remoteEvidenceVerdict !== null
        ? null
        : recognizeAgentProcess(confirmedRead.processName)
  if (confirmed) {
    args.markForegroundAgent()
    args.deps.publish({
      agent: confirmed.agent,
      agentEvidence: 'process-read',
      shellForeground: false,
      routingTrusted: true
    })
    args.deps.onAgentProcessRead(confirmed)
    if (args.reason === 'visible-pty') {
      args.deps.onVisibleForegroundSettled('agent')
    }
    return
  }
  const isConfirmedConcreteNonAgent =
    confirmedRead.processName !== null &&
    (confirmedRead.remoteEvidenceVerdict === null ||
      confirmedRead.remoteEvidenceVerdict === 'live') &&
    (isShellProcess(confirmedRead.processName) ||
      !isAgentForegroundWrapperProcess(confirmedRead.processName, args.recognized.agent))
  if (isConfirmedConcreteNonAgent) {
    if (args.reason === 'command' && args.retryDelay !== undefined) {
      args.scheduleRetry(args.retryDelay)
      return
    }
    args.clearAgentExpectation()
    // Fresh non-agent proof must veto stale explicit agent titles without latching shellForeground on unseeded panes.
    args.deps.publish({ agent: null, routingRevoked: true, shellForeground: false })
    if (args.reason === 'visible-pty') {
      args.deps.onVisibleForegroundSettled('inconclusive')
    }
    return
  }
  if (args.retryDelay !== undefined) {
    args.scheduleRetry(args.retryDelay)
    return
  }
  args.markForegroundAgent()
  args.deps.publish({
    agent: args.recognized.agent,
    agentEvidence: 'process-read',
    shellForeground: false
  })
  args.deps.onAgentProcessRead(args.recognized)
  if (args.reason === 'visible-pty') {
    args.deps.onVisibleForegroundSettled('inconclusive')
  }
}

export function shouldRetryUnrecognizedForegroundRead(args: {
  retryDelay: number | undefined
  reason: ForegroundReadReason
  processName: string | null
  hasConfirmationExpectation: boolean
  expectedAgent?: TerminalAgent
}): boolean {
  const { retryDelay, reason, processName, hasConfirmationExpectation, expectedAgent } = args
  if (retryDelay === undefined) {
    return false
  }
  const shouldRetryExpectedIdentity =
    hasConfirmationExpectation && (reason !== 'command-finished' || processName === null)
  return (
    shouldRetryExpectedIdentity ||
    (processName !== null &&
      (reason === 'command' || isAgentForegroundWrapperProcess(processName, expectedAgent)))
  )
}

export function settleUnrecognizedForegroundRead(args: {
  reason: ForegroundReadReason
  processName: string | null
  remoteEvidenceVerdict: 'live' | 'unverifiable' | 'exited' | null
  hasPriorAgentEvidence: boolean
  hadRoutingConfirmationExpectation: boolean
  expectedAgent?: TerminalAgent
  clearAgentEvidence: () => void
  clearAgentExpectation: () => void
  deps: Pick<
    PaneForegroundAgentTrackerDeps,
    | 'publish'
    | 'getPublishedEntry'
    | 'onConfirmedShellForeground'
    | 'onVisibleForegroundSettled'
    | 'onCommandFinishedUnavailable'
  >
}): void {
  const {
    reason,
    processName,
    remoteEvidenceVerdict,
    hasPriorAgentEvidence,
    hadRoutingConfirmationExpectation,
    expectedAgent,
    deps
  } = args
  if (reason === 'command') {
    args.clearAgentExpectation()
    if (remoteEvidenceVerdict !== null && remoteEvidenceVerdict !== 'live') {
      return
    }
    const isConcreteNonAgent =
      processName !== null &&
      (isShellProcess(processName) || !isAgentForegroundWrapperProcess(processName, expectedAgent))
    const revokeRouting =
      (hadRoutingConfirmationExpectation || hasPriorAgentEvidence) && isConcreteNonAgent
    deps.publish({
      agent: null,
      ...(revokeRouting ? { routingRevoked: true } : {}),
      shellForeground: false
    })
    return
  }
  if (reason === 'visible-pty') {
    if (hasPriorAgentEvidence && processName !== null && isShellProcess(processName)) {
      args.clearAgentEvidence()
      deps.publish({ agent: null, shellForeground: true })
      deps.onConfirmedShellForeground(reason)
      deps.onVisibleForegroundSettled('shell')
    } else if (
      hadRoutingConfirmationExpectation &&
      processName !== null &&
      isShellProcess(processName)
    ) {
      args.clearAgentExpectation()
      // Fresh shell proof on a discovery retry vetoes stale agent titles without latching shellForeground.
      deps.publish({ agent: null, routingRevoked: true, shellForeground: false })
      deps.onVisibleForegroundSettled('inconclusive')
    } else if (
      (hasPriorAgentEvidence || hadRoutingConfirmationExpectation) &&
      processName !== null &&
      !isAgentForegroundWrapperProcess(processName, expectedAgent) &&
      (remoteEvidenceVerdict === null || remoteEvidenceVerdict === 'live')
    ) {
      args.clearAgentExpectation()
      // Concrete non-agent, non-wrapper processes (e.g. vim.exe) must veto stale explicit agent titles.
      deps.publish({ agent: null, routingRevoked: true, shellForeground: false })
      deps.onVisibleForegroundSettled('inconclusive')
    } else {
      args.clearAgentExpectation()
      deps.onVisibleForegroundSettled('inconclusive')
    }
    return
  }
  if (reason === 'command-finished') {
    if (processName === null) {
      if (remoteEvidenceVerdict !== null && remoteEvidenceVerdict !== 'live') {
        args.clearAgentExpectation()
        deps.onVisibleForegroundSettled('inconclusive')
        deps.onCommandFinishedUnavailable()
        return
      }
      // Unverifiable inspection is not shell proof; retire stale routing after the bounded D ladder without asserting shell truth.
      const preserveRoutingRevoked = deps.getPublishedEntry()?.routingRevoked === true
      args.clearAgentEvidence()
      deps.publish({
        agent: null,
        ...(preserveRoutingRevoked ? { routingRevoked: true } : {}),
        shellForeground: false
      })
      deps.onVisibleForegroundSettled('inconclusive')
      deps.onCommandFinishedUnavailable()
      return
    }
    if (
      (hasPriorAgentEvidence || hadRoutingConfirmationExpectation) &&
      !isShellProcess(processName)
    ) {
      args.clearAgentExpectation()
      if (
        !isAgentForegroundWrapperProcess(processName, expectedAgent) &&
        (remoteEvidenceVerdict === null || remoteEvidenceVerdict === 'live')
      ) {
        // Concrete non-agent, non-wrapper processes (e.g. vim.exe) must veto stale explicit agent titles.
        deps.publish({ agent: null, routingRevoked: true, shellForeground: false })
      }
      // Settle any visible confirmation this read replaced, or its retained capability has no remaining owner to release it.
      deps.onVisibleForegroundSettled('inconclusive')
      return
    }
    // 133;D plus no foreground agent proves exit; reset evidence to restore ordinary commands’ no-RPC finish path.
    args.clearAgentEvidence()
    deps.publish({ agent: null, shellForeground: true })
    // Clear stale agent titles that the shell does not repaint.
    deps.onConfirmedShellForeground(reason)
  }
}
