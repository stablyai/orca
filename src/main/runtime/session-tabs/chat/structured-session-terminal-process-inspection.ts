import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { TerminalProcessInspection } from '../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'

type InspectionOptions = { expectedIncarnationId?: string; scanChildProcesses?: boolean }

type InspectionController = {
  inspectProcess?: (
    ptyId: string,
    options?: InspectionOptions
  ) => Promise<TerminalProcessInspection>
  getForegroundProcess: (ptyId: string) => Promise<string | null>
  hasChildProcesses?: (ptyId: string) => Promise<boolean>
}

export async function inspectStructuredSessionTerminalProcess(
  leafPtyId: string,
  terminalSelector: string,
  controller: InspectionController,
  options?: InspectionOptions
): Promise<TerminalProcessInspection> {
  if (controller.inspectProcess) {
    // Preserve one-argument unfenced calls; providers may use arity to select legacy versus fenced inspection.
    const inspection =
      options === undefined
        ? await controller.inspectProcess(leafPtyId)
        : await controller.inspectProcess(leafPtyId, options)
    const evidence = inspection.foregroundProcessEvidence
    // The runtime handle is the wire identity; the host-owned leaf PTY id stays internal.
    const relayPtyId = parseAppSshPtyId(leafPtyId)?.relayPtyId
    const evidenceBelongsToLeaf =
      evidence !== undefined && (evidence.ptyId === leafPtyId || evidence.ptyId === relayPtyId)
    return evidenceBelongsToLeaf
      ? { ...inspection, foregroundProcessEvidence: { ...evidence, ptyId: terminalSelector } }
      : inspection
  }
  const foregroundProcess = await controller.getForegroundProcess(leafPtyId)
  const hasChildProcesses = (await controller.hasChildProcesses?.(leafPtyId)) ?? false
  return { foregroundProcess, hasChildProcesses }
}
