import {
  recognizeAgentProcess,
  type RecognizedAgentProcess
} from '../../../../../../../shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '../../../../../../../shared/agent-status/process/shell-process-detection'
import type {
  ForegroundReadReason,
  PaneForegroundAgentTrackerDeps
} from './pane-foreground-agent-tracker-contract'
import type { createPaneForegroundProcessReader } from './pane-foreground-process-reader'

type ProcessReader = ReturnType<typeof createPaneForegroundProcessReader>

/** Confirms an unconfirmed agent read before authorizing Windows ConPTY CSI-u input bytes. */
export async function confirmDiscoveredAgentForRouting(args: {
  ptyId: string
  reason: ForegroundReadReason
  recognized: RecognizedAgentProcess
  readProcess: ProcessReader
  isFenced: (remote: boolean, expectedIncarnationId: string | null) => boolean
  settleAborted: () => void
  hasPriorAgentEvidence: () => boolean
  markForegroundAgent: () => void
  clearAgentEvidence: () => void
  clearAgentExpectation: () => void
  deps: Pick<
    PaneForegroundAgentTrackerDeps,
    'publish' | 'onAgentProcessRead' | 'onConfirmedShellForeground' | 'onVisibleForegroundSettled'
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
    args.deps.onAgentProcessRead?.(confirmed)
    if (args.reason === 'visible-pty') {
      args.deps.onVisibleForegroundSettled?.('agent')
    }
    return
  }
  if (confirmedRead.processName !== null && isShellProcess(confirmedRead.processName)) {
    if (args.reason === 'visible-pty') {
      if (args.hasPriorAgentEvidence()) {
        args.clearAgentEvidence()
        args.deps.publish({ agent: null, shellForeground: true })
        args.deps.onConfirmedShellForeground?.(args.reason)
        args.deps.onVisibleForegroundSettled?.('shell')
      } else {
        args.deps.onVisibleForegroundSettled?.('inconclusive')
      }
    } else if (args.reason === 'command') {
      args.clearAgentExpectation()
      args.deps.publish({ agent: null, shellForeground: false })
    }
    return
  }
  args.markForegroundAgent()
  args.deps.publish({
    agent: args.recognized.agent,
    agentEvidence: 'process-read',
    shellForeground: false
  })
  args.deps.onAgentProcessRead?.(args.recognized)
  if (args.reason === 'visible-pty') {
    args.deps.onVisibleForegroundSettled?.('inconclusive')
  }
}

export function settleUnrecognizedForegroundRead(args: {
  reason: ForegroundReadReason
  processName: string | null
  remoteEvidenceVerdict: 'live' | 'unverifiable' | 'exited' | null
  hasPriorAgentEvidence: boolean
  clearAgentEvidence: () => void
  clearAgentExpectation: () => void
  deps: Pick<
    PaneForegroundAgentTrackerDeps,
    | 'publish'
    | 'onConfirmedShellForeground'
    | 'onVisibleForegroundSettled'
    | 'onCommandFinishedUnavailable'
  >
}): void {
  const { reason, processName, remoteEvidenceVerdict, hasPriorAgentEvidence, deps } = args
  if (reason === 'command') {
    if (remoteEvidenceVerdict !== null && remoteEvidenceVerdict !== 'live') {
      args.clearAgentExpectation()
      return
    }
    args.clearAgentExpectation()
    deps.publish({ agent: null, shellForeground: false })
    return
  }
  if (reason === 'visible-pty') {
    if (hasPriorAgentEvidence && processName !== null && isShellProcess(processName)) {
      args.clearAgentEvidence()
      deps.publish({ agent: null, shellForeground: true })
      deps.onConfirmedShellForeground?.(reason)
      deps.onVisibleForegroundSettled?.('shell')
    } else {
      deps.onVisibleForegroundSettled?.('inconclusive')
    }
    return
  }
  if (reason === 'command-finished') {
    if (processName === null) {
      if (remoteEvidenceVerdict !== null && remoteEvidenceVerdict !== 'live') {
        deps.onCommandFinishedUnavailable?.()
        return
      }
      // Unverifiable inspection is not shell proof; retire stale routing after the bounded D ladder without asserting shell truth.
      args.clearAgentEvidence()
      deps.publish({ agent: null, shellForeground: false })
      deps.onCommandFinishedUnavailable?.()
      return
    }
    if (hasPriorAgentEvidence && !isShellProcess(processName)) {
      // Settle any visible confirmation this read replaced, or its retained capability has no remaining owner to release it.
      deps.onVisibleForegroundSettled?.('inconclusive')
      return
    }
    // 133;D plus no foreground agent proves exit; reset evidence to restore ordinary commands’ no-RPC finish path.
    args.clearAgentEvidence()
    deps.publish({ agent: null, shellForeground: true })
    // Clear stale agent titles that the shell does not repaint.
    deps.onConfirmedShellForeground?.(reason)
  }
}
