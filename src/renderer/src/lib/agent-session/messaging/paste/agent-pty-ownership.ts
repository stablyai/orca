import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { getRemoteRuntimePtyOwner } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import {
  isOwnershipReleaseHeld,
  isPtyDetachedFromWindow
} from '@/runtime/window-ownership/pty-ownership-release-hold'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundProcess,
  isAgentForegroundWrapperProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import {
  verifiedProcessKeyFor,
  type TerminalForegroundSample
} from '#shared/terminal/pty/lifecycle/terminal-foreground-observation'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'

export type AgentForegroundInspection = Pick<
  TerminalProcessInspection,
  'foregroundProcess' | 'verifiedForegroundAgent' | 'verifiedForegroundProcessKey'
>

export type AgentForegroundObservation = Pick<
  Extract<TerminalForegroundSample, { verdict: 'observed' }>,
  'processName' | 'verifiedForegroundAgent' | 'verifiedForegroundProcessKey'
>

type AgentForegroundIdentity = Pick<
  AgentForegroundInspection | AgentForegroundObservation,
  'verifiedForegroundAgent' | 'verifiedForegroundProcessKey'
>

/** Per-delivery verified-process pin; a replacement process may not inherit an earlier process's writes. */
export type AgentPtyOwnership = {
  readonly ptyId: string
  readonly agent: TuiAgent
  holds: (ptyId: string) => Promise<boolean>
  accepts: (ptyId: string, inspection: AgentForegroundInspection) => boolean
  acceptsObservation: (ptyId: string, observation: AgentForegroundObservation) => boolean
}

/** True when a local PTY handoff is held or detached, so a write could replay to another owner. */
export function isOwnershipHandoffBlocked(ptyId: string): boolean {
  if (getRemoteRuntimePtyOwner(ptyId)) {
    return false
  }
  return isPtyDetachedFromWindow(ptyId) || isOwnershipReleaseHeld(ptyId)
}

export function createAgentPtyOwnership(ptyId: string, agent: TuiAgent): AgentPtyOwnership {
  let pinnedKey: string | null = null

  const accepts = (
    observedPtyId: string,
    foregroundProcess: string | null | undefined,
    source: AgentForegroundIdentity
  ): boolean => {
    if (observedPtyId !== ptyId) {
      return false
    }
    const key = verifiedProcessKeyFor(source, agent)
    if (!key) {
      return false
    }
    const foreground = foregroundProcess?.toLowerCase() ?? ''
    if (!isAgentForegroundProcess(foreground, agent, { verifiedForegroundAgent: agent })) {
      return false
    }
    if (pinnedKey === null) {
      pinnedKey = key
      return true
    }
    return key === pinnedKey
  }

  return {
    ptyId,
    agent,
    holds: async (observedPtyId) => {
      if (observedPtyId !== ptyId) {
        return false
      }
      try {
        const inspection = await inspectRuntimeTerminalProcess(ptyId)
        return accepts(ptyId, inspection.foregroundProcess, inspection)
      } catch {
        // Transient PTY inspection failures prove nothing.
        return false
      }
    },
    accepts: (observedPtyId, inspection) =>
      accepts(observedPtyId, inspection.foregroundProcess, inspection),
    acceptsObservation: (observedPtyId, observation) =>
      accepts(observedPtyId, observation.processName, observation)
  }
}

/** Fresh positive proof that `agent` owns the PTY foreground; wrappers count only for unverified agents. */
export async function agentHoldsPty(
  ptyId: string,
  agent: TuiAgent,
  acceptWrapper: boolean,
  ownership?: AgentPtyOwnership
): Promise<boolean> {
  if (requiresVerifiedForegroundAgent(agent)) {
    const verifier = ownership ?? createAgentPtyOwnership(ptyId, agent)
    return verifier.agent === agent && (await verifier.holds(ptyId))
  }
  try {
    const process = await inspectRuntimeTerminalProcess(ptyId)
    const foreground = process.foregroundProcess?.toLowerCase() ?? ''
    // Wrapped agents may expose only python/node comm locally or over SSH; require a known wrapper plus a live non-shell child.
    return (
      isAgentForegroundProcess(foreground, agent, process) ||
      (acceptWrapper &&
        !requiresVerifiedForegroundAgent(agent) &&
        isAgentForegroundWrapperProcess(foreground) &&
        !isShellProcess(foreground) &&
        process.hasChildProcesses === true)
    )
  } catch {
    // Transient PTY inspection failures prove nothing.
    return false
  }
}
