import { recognizeAgentProcessFromCommandLine } from '#shared/agent-status/process/agent-process-recognition'
import { readWindowsProcessTableFresh } from '../../../windows/windows-process-table'
import { readWindowsConsoleAttachedProcessIds } from './console-attached-processes'

function readBirthFromRows(
  rows: readonly { pid: number; creationTimeMs?: number }[],
  pid: number
): number | null {
  const born = rows.find((row) => row.pid === pid)?.creationTimeMs
  return typeof born === 'number' && Number.isSafeInteger(born) && born > 0 ? born : null
}

/** For first input only: a fresh console with one launch chain, not a cached or detached agent. */
export async function readWindowsGjcLaunchConsole(
  rootPid: number,
  launchObservedAt: number
): Promise<string | null> {
  const before = await readWindowsProcessTableFresh().catch(() => null)
  const rootBorn = before ? readBirthFromRows(before, rootPid) : null
  if (rootBorn === null || rootBorn > launchObservedAt) {
    return null
  }
  const attached = await readWindowsConsoleAttachedProcessIds(rootPid)
  if (!attached?.has(rootPid)) {
    return null
  }
  const snapshot = await readWindowsProcessTableFresh().catch(() => null)
  if (!snapshot) {
    return null
  }
  const rows = snapshot.filter((row) => attached.has(row.pid))
  if (rows.length !== attached.size) {
    return null
  }
  const byId = new Map(rows.map((row) => [row.pid, row]))
  const parents = new Set(rows.filter((row) => row.pid !== rootPid).map((row) => row.ppid))
  const leaves = rows.filter((row) => !parents.has(row.pid))
  const agent = leaves.length === 1 ? leaves[0] : undefined
  if (
    !agent?.creationTimeMs ||
    agent.commandLineUnavailable ||
    recognizeAgentProcessFromCommandLine(agent.command)?.agent !== 'gajae-code'
  ) {
    return null
  }
  let row = agent
  let count = 1
  while (row.pid !== rootPid) {
    const parent = byId.get(row.ppid)
    if (
      ++count > rows.length ||
      !parent?.creationTimeMs ||
      !row.creationTimeMs ||
      parent.creationTimeMs > row.creationTimeMs
    ) {
      return null
    }
    row = parent
  }
  if (count !== rows.length || row.creationTimeMs !== rootBorn) {
    return null
  }
  const after = await readWindowsProcessTableFresh().catch(() => null)
  if (
    !after ||
    readBirthFromRows(after, rootPid) !== rootBorn ||
    readBirthFromRows(after, agent.pid) !== agent.creationTimeMs
  ) {
    return null
  }
  return `${rootPid}:${rootBorn}/${agent.pid}:${agent.creationTimeMs}`
}
