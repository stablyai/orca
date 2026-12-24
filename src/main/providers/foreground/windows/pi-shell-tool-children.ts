import type { RecognizedAgentProcess } from '../../../../shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import type { WindowsProcessRow } from './process-rows'

type RecognizedWindowsProcessRow = WindowsProcessRow & { recognized: RecognizedAgentProcess }

// Pi's bash tool spawns its shell with stdin ignored or piped, so an agent under it is a tool child, not a replacement.
export function withoutPiShellToolChildren<T extends RecognizedWindowsProcessRow>(
  recognized: readonly T[],
  candidates: readonly WindowsProcessRow[]
): readonly T[] {
  const piProcesses = recognized.filter((candidate) => candidate.recognized.agent === 'pi')
  if (piProcesses.length === 0) {
    return recognized
  }
  const candidatesByPid = new Map(candidates.map((candidate) => [candidate.pid, candidate]))
  return recognized.filter(
    (candidate) => !piProcesses.some((pi) => reachedThroughShell(pi, candidate, candidatesByPid))
  )
}

function reachedThroughShell(
  ancestor: WindowsProcessRow,
  descendant: WindowsProcessRow,
  candidatesByPid: ReadonlyMap<number, WindowsProcessRow>
): boolean {
  let throughShell = false
  let current = candidatesByPid.get(descendant.ppid)
  while (current) {
    if (current.pid === ancestor.pid) {
      return throughShell
    }
    throughShell ||= isShellProcess(current.name)
    current = candidatesByPid.get(current.ppid)
  }
  return false
}
