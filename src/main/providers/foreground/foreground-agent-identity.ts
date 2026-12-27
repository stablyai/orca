import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import { getFreshProcessTableSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '#shared/process-observation/tables/process-table-snapshot'
import type { WindowsProcessRow } from './windows/process-rows'
import {
  readPaneConsoleProcessIds,
  readWindowsConsoleAttachedProcessIds
} from './windows/console-attached-processes'
import {
  normalizeProcessStartToken,
  readProcessStartToken
} from './foreground-process-executable-reader'
import { _resetLocalExecutableStaticIdentityCache } from '../../agent-executable/agent-executable-static-identity'
import {
  isLiveProcessState,
  matchVerificationAgentInCommand,
  selectPosixForegroundAgent,
  selectVerificationRow,
  selectVerificationRowWithArgv,
  samePosixSelection,
  type ForegroundIdentityCandidate
} from './foreground-agent-identity-selection'
import {
  exactArgvReader,
  verifyForegroundProcessAgentIdentity,
  type ForegroundIdentityVerificationDeps
} from './foreground-agent-identity-verification'

export {
  isLiveProcessState,
  matchVerificationAgentInCommand,
  matchVerificationAgentInCommandTokens,
  type ForegroundIdentityCandidate
} from './foreground-agent-identity-selection'
export type { ForegroundIdentityVerificationDeps } from './foreground-agent-identity-verification'
export { verifyForegroundProcessAgentIdentity } from './foreground-agent-identity-verification'

export async function resolveVerifiedPosixForegroundAgent(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  deps: ForegroundIdentityVerificationDeps = {}
): Promise<TuiAgent | null> {
  const platform = deps.platform ?? process.platform
  const readArgv = exactArgvReader(deps, platform)
  const selected = await selectPosixForegroundAgent(rows, rootPid, platform, readArgv)
  if (!selected) {
    return null
  }
  if (!(await verifyForegroundProcessAgentIdentity(selected.candidate, deps))) {
    return null
  }
  let freshRows: readonly ProcessTableRow[] | null
  try {
    freshRows = await (deps.readFreshSnapshot
      ? deps.readFreshSnapshot()
      : getFreshProcessTableSnapshot())
  } catch {
    return null
  }
  if (!freshRows) {
    return null
  }
  const fresh = await selectPosixForegroundAgent(freshRows, rootPid, platform, readArgv)
  return fresh && samePosixSelection(selected, fresh) ? fresh.agent : null
}

export async function resolveVerifiedTtyGroupForegroundAgent(
  rows: readonly ProcessTableRow[],
  foregroundPgid: number,
  deps: ForegroundIdentityVerificationDeps = {}
): Promise<TuiAgent | null> {
  const foreground = rows.filter(
    (row) => row.pgid === foregroundPgid && isLiveProcessState(row.stat)
  )
  if (
    foreground.length === 0 ||
    foreground.some((row) => unreadableArgvName(row.command) !== null)
  ) {
    return null
  }
  const platform = deps.platform ?? process.platform
  const matched = await selectVerificationRowWithArgv(
    foreground,
    platform,
    exactArgvReader(deps, platform)
  )
  if (!matched) {
    return null
  }
  const startToken =
    normalizeProcessStartToken(matched.row.startTime) ||
    normalizeProcessStartToken(
      await (deps.readStartToken
        ? deps.readStartToken(matched.row.pid)
        : readProcessStartToken(matched.row.pid, platform))
    )
  if (!startToken) {
    return null
  }
  const candidate: ForegroundIdentityCandidate = {
    agent: matched.agent,
    pid: matched.row.pid,
    startToken,
    command: matched.row.command,
    ...(matched.exactArgv ? { exactArgv: matched.exactArgv } : {})
  }
  return (await verifyForegroundProcessAgentIdentity(candidate, deps)) ? matched.agent : null
}

export async function resolveVerifiedWindowsForegroundAgent(
  rows: readonly WindowsProcessRow[],
  rootPid: number,
  deps: ForegroundIdentityVerificationDeps = {}
): Promise<TuiAgent | null> {
  const index = getProcessTableIndex(rows)
  const root = index.byPid.get(rootPid)
  if (!root) {
    return null
  }
  const candidates = collectDescendantsFromIndex(index, rootPid)
  const readConsole =
    deps.readConsoleAttachedProcessIds ??
    ((memberPid: number) => readWindowsConsoleAttachedProcessIds(memberPid))
  const consoleProcessIds = await readPaneConsoleProcessIds(
    rootPid,
    {
      candidates,
      anchorRow: null,
      ...(root.creationTimeMs !== undefined ? { rootCreationTimeMs: root.creationTimeMs } : {})
    },
    (candidate) => matchVerificationAgentInCommand(candidate.command, 'win32') !== null,
    readConsole
  ).catch(() => null)
  if (!consoleProcessIds) {
    return null
  }
  const attached = candidates.filter((row) => consoleProcessIds.has(row.pid))
  const matched = selectVerificationRow(attached, 'win32')
  if (
    !matched ||
    matched.row.creationTimeMs === undefined ||
    // Query-denied rows leave `command` empty or collapse it to `name` without an absolute image path; fail closed.
    !matched.row.command ||
    matched.row.command === matched.row.name
  ) {
    return null
  }
  const candidate: ForegroundIdentityCandidate = {
    agent: matched.agent,
    pid: matched.row.pid,
    startToken: String(matched.row.creationTimeMs),
    command: matched.row.command
  }
  if (!(await verifyForegroundProcessAgentIdentity(candidate, { ...deps, platform: 'win32' }))) {
    return null
  }
  const confirmedConsole = await readConsole(rootPid).catch(() => null)
  return confirmedConsole?.has(candidate.pid) ? matched.agent : null
}

/** @internal - tests need an isolated static identity cache between cases. */
export function _resetForegroundAgentIdentityCache(): void {
  _resetLocalExecutableStaticIdentityCache()
}
