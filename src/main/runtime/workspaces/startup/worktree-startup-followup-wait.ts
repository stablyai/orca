import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import type { TerminalHoldReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import {
  isAgentForegroundProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { verifiedProcessKeyFor } from '#shared/terminal/pty/lifecycle/terminal-foreground-observation'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { AGENT_READY_TIMEOUT_MS } from '../../rpc/methods/agent-launch/agent-launch-readiness-budget'
import {
  readConsistentForegroundEvidence,
  type ForegroundProcessInspection
} from '../../terminal/wait/launched-agent-foreground-owner'

const FOLLOWUP_POLL_MS = 150
const FOLLOWUP_ATTEMPTS = 30

export type WorktreeStartupFollowupHost = {
  getPtyId: (handle: string) => string | null
  getForegroundProcess: (ptyId: string) => Promise<string | null>
  inspectProcess?: (ptyId: string) => Promise<ForegroundProcessInspection>
  hasChildProcesses?: (ptyId: string) => Promise<boolean>
}

export type WorktreeStartupFollowupWaitOptions = {
  /** Verified-only acquisition shares the launch's one deadline instead of the 30-attempt cap. */
  deadline?: number
  /** Reports why the agent never reached the foreground before the wait gave up. */
  onHold?: (reason: TerminalHoldReason) => void
}

export async function waitForWorktreeStartupFollowup(
  host: WorktreeStartupFollowupHost,
  handle: string,
  agent: TuiAgent,
  signal?: AbortSignal,
  proof?: { verifiedProcessKey?: string } | ((reason: TerminalHoldReason) => void),
  options: WorktreeStartupFollowupWaitOptions = {}
): Promise<string | null> {
  // Upstream passed onHold in the proof slot; branch callers pass a proof sink plus options.
  const onHold = typeof proof === 'function' ? proof : options.onHold
  const proofSink = typeof proof === 'function' ? undefined : proof
  const fail = (shell = false): null => {
    onHold?.(shell ? 'launch_foreground_shell' : 'launch_foreground_unknown')
    return null
  }
  const failForForeground = (foreground: string | null): null =>
    fail(!!foreground?.trim() && isShellProcess(foreground))
  const ptyId = host.getPtyId(handle)
  if (!ptyId) {
    return fail()
  }
  const verifyForeground = requiresVerifiedForegroundAgent(agent)
  // Without an inspector this host can never supply the verified process key.
  if (verifyForeground && typeof host.inspectProcess !== 'function') {
    return fail()
  }
  // Verified-only agents get the normal readiness budget; other agents keep the 30-attempt cap.
  const deadline = verifyForeground
    ? (options.deadline ?? Date.now() + AGENT_READY_TIMEOUT_MS)
    : undefined
  // Verified reads also fail on a rebound handle or once the shared deadline elapses.
  const waitInvalid = (): boolean =>
    signal?.aborted === true ||
    (verifyForeground && host.getPtyId(handle) !== ptyId) ||
    (deadline !== undefined && Date.now() >= deadline)
  const failInvalidWait = (): null =>
    signal?.aborted === true || (verifyForeground && host.getPtyId(handle) !== ptyId)
      ? fail()
      : failForForeground(lastForeground)
  let lastForeground: string | null = null
  for (let attempt = 0; attempt < FOLLOWUP_ATTEMPTS || deadline !== undefined; attempt += 1) {
    const remaining = deadline === undefined ? undefined : deadline - Date.now()
    if (remaining !== undefined && remaining <= 0) {
      return failForForeground(lastForeground)
    }
    if (attempt > 0) {
      const pause =
        remaining === undefined
          ? FOLLOWUP_POLL_MS
          : Math.max(0, Math.min(FOLLOWUP_POLL_MS, remaining))
      await (signal
        ? delayUnlessAborted(pause, signal)
        : new Promise<void>((resolve) => setTimeout(resolve, pause)))
    }
    // An abort, elapsed deadline or rebound handle invalidates the wait.
    if (waitInvalid()) {
      return failInvalidWait()
    }
    lastForeground = null
    try {
      // A slow inspection must not outlive the shared deadline; a late proof is no proof.
      const inspected = verifyForeground
        ? await inspectBeforeDeadline(host.inspectProcess, ptyId, deadline, signal)
        : null
      // A late, aborted or rebound inspection proves nothing; non-verified reads keep polling.
      if (verifyForeground && waitInvalid()) {
        return failInvalidWait()
      }
      const evidence = readConsistentForegroundEvidence(inspected)
      const foregroundProcess = verifyForeground
        ? (inspected?.foregroundProcess ?? null)
        : await host.getForegroundProcess(ptyId)
      lastForeground = foregroundProcess
      const processKey = verifyForeground ? verifiedProcessKeyFor(evidence, agent) : undefined
      const matched =
        (isAgentForegroundProcess(foregroundProcess, agent, {
          verifiedForegroundAgent: evidence.verifiedForegroundAgent
        }) &&
          (!verifyForeground || processKey !== undefined)) ||
        (attempt >= 4 &&
          !verifyForeground &&
          foregroundProcess?.trim() &&
          !isShellProcess(foregroundProcess) &&
          ((await host.hasChildProcesses?.(ptyId).catch(() => false)) ?? false))
      if (matched) {
        if (proofSink) {
          proofSink.verifiedProcessKey = verifyForeground ? processKey : undefined
        }
        return ptyId
      }
    } catch {
      // Ignore transient PTY inspection failures and keep polling.
    }
  }
  return failForForeground(lastForeground)
}

/** Undefined on a failed/absent inspection, which polling may retry; a deadline timeout ends the wait. */
async function inspectBeforeDeadline(
  inspect: ((ptyId: string) => Promise<ForegroundProcessInspection>) | undefined,
  ptyId: string,
  deadline: number | undefined,
  signal: AbortSignal | undefined
): Promise<ForegroundProcessInspection | null | undefined> {
  if (!inspect) {
    return undefined
  }
  const inspection = waitForPromiseWithSignal(inspect(ptyId), signal).catch(() => null)
  if (deadline === undefined) {
    return await inspection
  }
  return await withTimeout(inspection, Math.max(1, deadline - Date.now()), null)
}
