import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundProcess,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { verifiedProcessKeyFor } from '#shared/terminal/pty/lifecycle/terminal-foreground-observation'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'

export type ForegroundProcessInspection = Pick<
  TerminalProcessInspection,
  | 'foregroundProcess'
  | 'verifiedForegroundAgent'
  | 'verifiedForegroundProcessKey'
  | 'foregroundObservation'
>

export type ExactAgentProof = { named: boolean; foregroundProcessKey?: string }

type ForegroundEvidenceSource = {
  verifiedForegroundAgent?: TerminalAgent | null
  verifiedForegroundProcessKey?: string
}

function markedForegroundEvidence(
  source: ForegroundEvidenceSource
): { source: ForegroundEvidenceSource; hasAgent: boolean; hasKey: boolean } | null {
  const hasAgent = 'verifiedForegroundAgent' in source
  const hasKey = 'verifiedForegroundProcessKey' in source
  return hasAgent || hasKey ? { source, hasAgent, hasKey } : null
}

function sameMarkedForegroundEvidence(
  left: ReturnType<typeof markedForegroundEvidence>,
  right: ReturnType<typeof markedForegroundEvidence>
): boolean {
  if (!left || !right) {
    return left === right
  }
  return (
    left.hasAgent === right.hasAgent &&
    left.source.verifiedForegroundAgent === right.source.verifiedForegroundAgent &&
    left.hasKey === right.hasKey &&
    left.source.verifiedForegroundProcessKey === right.source.verifiedForegroundProcessKey
  )
}

/** Read the verified agent and its process key from one matching host answer or sample. */
export function readConsistentForegroundEvidence(
  inspection: ForegroundProcessInspection | null | undefined
): { verifiedForegroundAgent?: TerminalAgent | null; verifiedForegroundProcessKey?: string } {
  if (!inspection) {
    return { verifiedForegroundAgent: undefined }
  }
  const top = markedForegroundEvidence(inspection)
  const observation =
    inspection.foregroundObservation && typeof inspection.foregroundObservation === 'object'
      ? inspection.foregroundObservation
      : undefined
  const nested = observation ? markedForegroundEvidence(observation) : null
  if (observation && !sameMarkedForegroundEvidence(top, nested)) {
    return { verifiedForegroundAgent: null }
  }
  const mark = top ?? nested
  if (!mark) {
    return { verifiedForegroundAgent: undefined }
  }
  const agent = mark.source.verifiedForegroundAgent
  if (typeof agent !== 'string' || agent.length === 0) {
    return { verifiedForegroundAgent: null }
  }
  if (!mark.hasKey) {
    return { verifiedForegroundAgent: agent }
  }
  const processKey = verifiedProcessKeyFor(mark.source, agent)
  return processKey
    ? { verifiedForegroundAgent: agent, verifiedForegroundProcessKey: processKey }
    : { verifiedForegroundAgent: null }
}

export function setExactAgentProof(
  exact: ExactAgentProof | undefined,
  named: boolean,
  processKey?: string
): void {
  if (!exact) {
    return
  }
  exact.named = named
  if (processKey) {
    exact.foregroundProcessKey = processKey
  } else {
    delete exact.foregroundProcessKey
  }
}

function readInspectionAgentProof(
  inspection: ForegroundProcessInspection | null | undefined,
  agent: TuiAgent
): { verified: boolean; processKey?: string } {
  const evidence = readConsistentForegroundEvidence(inspection)
  const verified =
    evidence.verifiedForegroundAgent === agent &&
    isAgentForegroundProcess(inspection?.foregroundProcess, agent, {
      verifiedForegroundAgent: evidence.verifiedForegroundAgent
    })
  if (!verified) {
    return { verified: false }
  }
  const processKey = verifiedProcessKeyFor(evidence, agent)
  return processKey ? { verified: true, processKey } : { verified: true }
}

export function inspectionVerifiesAgent(
  inspection: ForegroundProcessInspection | null | undefined,
  agent: TuiAgent
): boolean {
  return readInspectionAgentProof(inspection, agent).verified
}

export async function readWindowsLaunchedAgentForeground(
  controller: Pick<RuntimePtyController, 'inspectProcess' | 'confirmShellForeground'>,
  ptyId: string,
  agent: TuiAgent | null,
  expectedIncarnationId: string | undefined,
  exact?: ExactAgentProof
): Promise<LaunchedAgentForeground> {
  if (agent !== null && requiresVerifiedForegroundAgent(agent)) {
    let verified = false
    try {
      const inspection = expectedIncarnationId
        ? await controller.inspectProcess?.(ptyId, { expectedIncarnationId })
        : await controller.inspectProcess?.(ptyId)
      const proof = readInspectionAgentProof(inspection, agent)
      verified = proof.verified
      setExactAgentProof(exact, verified, proof.processKey)
    } catch {
      setExactAgentProof(exact, false)
    }
    if (verified) {
      return 'agent'
    }
  }
  return (await controller.confirmShellForeground?.(ptyId)) ? 'shell' : 'unknown'
}

export async function confirmAgentNameAtOwner(
  controller:
    | Pick<RuntimePtyController, 'confirmForegroundProcess' | 'inspectProcess'>
    | null
    | undefined,
  ptyId: string,
  agent: TuiAgent,
  exact?: ExactAgentProof
): Promise<LaunchedAgentForeground> {
  if (requiresVerifiedForegroundAgent(agent)) {
    const inspection = await controller?.inspectProcess?.(ptyId).catch(() => null)
    const proof = readInspectionAgentProof(inspection, agent)
    setExactAgentProof(exact, proof.verified, proof.processKey)
    return proof.verified ? 'agent' : 'unknown'
  }
  const name = (await controller?.confirmForegroundProcess?.(ptyId)) ?? null
  const matched = recognizeAgentProcess(name)?.agent === agent
  setExactAgentProof(exact, matched)
  return matched ? 'agent' : 'unknown'
}
