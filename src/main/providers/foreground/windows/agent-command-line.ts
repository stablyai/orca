import { resolveWindowsForegroundIdentity } from './agent-process'
import { queryWindowsPaneProcessInventory, type WindowsProcessCandidate } from './process-rows'

const MAX_WINDOWS_FOREGROUND_COMMAND_LINE_CHARS = 1024

/** Observed kernel command line of the resolved unambiguous console-attached foreground anchor. */
export function collectWindowsForegroundCommandLines(
  candidates: readonly WindowsProcessCandidate[],
  identity: { processName: string | null; processId?: number }
): string[] | undefined {
  if (!identity.processName || identity.processId === undefined) {
    return undefined
  }
  const anchor = candidates.find((candidate) => candidate.pid === identity.processId)
  if (!anchor || anchor.hasCommandLine !== true) {
    return undefined
  }
  return [anchor.command.slice(0, MAX_WINDOWS_FOREGROUND_COMMAND_LINE_CHARS)]
}

/** Command line of the pane's foreground agent process, from one fresh native table read. */
export async function resolveWindowsAgentForegroundCommandLine(
  shellPid: number,
  foregroundProcess: string
): Promise<string | null> {
  const inventory = await queryWindowsPaneProcessInventory(shellPid, { fresh: true })
  if (!inventory) {
    return null
  }
  const { processId } = resolveWindowsForegroundIdentity(
    inventory.candidates,
    foregroundProcess,
    undefined
  )
  return processId === undefined
    ? null
    : (inventory.candidates.find((candidate) => candidate.pid === processId)?.command ?? null)
}
