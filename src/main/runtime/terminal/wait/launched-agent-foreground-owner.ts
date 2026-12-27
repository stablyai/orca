import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundProcess,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'

type OwnerForegroundInspection = {
  foregroundProcess: string | null
  verifiedForegroundAgent?: TerminalAgent | null
}

export function inspectionVerifiesAgent(
  inspection: OwnerForegroundInspection | null | undefined,
  agent: TuiAgent
): boolean {
  return (
    inspection?.verifiedForegroundAgent === agent &&
    isAgentForegroundProcess(inspection.foregroundProcess, agent, {
      verifiedForegroundAgent: inspection.verifiedForegroundAgent
    })
  )
}

export async function readWindowsLaunchedAgentForeground(
  controller: Pick<RuntimePtyController, 'inspectProcess' | 'confirmShellForeground'>,
  ptyId: string,
  agent: TuiAgent | null,
  expectedIncarnationId: string | undefined,
  exact?: { named: boolean }
): Promise<LaunchedAgentForeground> {
  if (agent !== null && requiresVerifiedForegroundAgent(agent)) {
    let verified = false
    try {
      const inspection = expectedIncarnationId
        ? await controller.inspectProcess?.(ptyId, { expectedIncarnationId })
        : await controller.inspectProcess?.(ptyId)
      verified = inspectionVerifiesAgent(inspection, agent)
      if (exact) {
        exact.named = verified
      }
    } catch {
      if (exact) {
        exact.named = false
      }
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
  agent: TuiAgent
): Promise<LaunchedAgentForeground> {
  if (requiresVerifiedForegroundAgent(agent)) {
    const inspection = await controller?.inspectProcess?.(ptyId).catch(() => null)
    return inspectionVerifiesAgent(inspection, agent) ? 'agent' : 'unknown'
  }
  const name = (await controller?.confirmForegroundProcess?.(ptyId)) ?? null
  return recognizeAgentProcess(name)?.agent === agent ? 'agent' : 'unknown'
}
