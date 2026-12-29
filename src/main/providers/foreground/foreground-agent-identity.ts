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
  sameForegroundCandidate,
  samePosixSelection,
  withProcessDepths,
  type ForegroundIdentityCandidate
} from './foreground-agent-identity-selection'
import {
  exactArgvReader,
  verifyForegroundProcessAgentIdentity,
  waitForCallerDeadline,
  type ForegroundIdentityVerificationDeps
} from './foreground-agent-identity-verification'
import {
  verifiedForegroundProcessProof,
  type VerifiedForegroundProcessProof
} from './verified-foreground-process-proof'

export {
  isLiveProcessState,
  matchVerificationAgentInCommand,
  type ForegroundIdentityCandidate
} from './foreground-agent-identity-selection'
export type { ForegroundIdentityVerificationDeps } from './foreground-agent-identity-verification'
export { verifyForegroundProcessAgentIdentity } from './foreground-agent-identity-verification'

export async function resolveVerifiedPosixForegroundAgentProof(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  deps: ForegroundIdentityVerificationDeps = {}
): Promise<VerifiedForegroundProcessProof | null> {
  const platform = deps.platform ?? process.platform
  const readArgv = exactArgvReader(deps, platform)
  const selected = await selectPosixForegroundAgent(
    rows,
    rootPid,
    platform,
    readArgv,
    deps.stepScriptTarget
  )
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
  const fresh = await selectPosixForegroundAgent(
    freshRows,
    rootPid,
    platform,
    readArgv,
    deps.stepScriptTarget
  )
  return fresh && samePosixSelection(selected, fresh)
    ? verifiedForegroundProcessProof(
        fresh.agent,
        platform,
        fresh.candidate.pid,
        fresh.candidate.startToken
      )
    : null
}

type TtyGroupVerificationDeps = ForegroundIdentityVerificationDeps &
  Required<Pick<ForegroundIdentityVerificationDeps, 'readFreshSnapshot'>>

async function selectTtyGroupCandidate(
  rows: readonly ProcessTableRow[],
  foregroundPgid: number,
  deps: TtyGroupVerificationDeps,
  platform: NodeJS.Platform
): Promise<ForegroundIdentityCandidate | null> {
  if (rows.some((row) => row.tpgid !== foregroundPgid)) {
    return null
  }
  const foreground = withProcessDepths(rows).filter(
    (row) => row.pgid === foregroundPgid && isLiveProcessState(row.stat)
  )
  if (
    foreground.length === 0 ||
    foreground.some((row) => !row.command.trim() || unreadableArgvName(row.command) !== null)
  ) {
    return null
  }
  const matched = await selectVerificationRowWithArgv(
    foreground,
    platform,
    exactArgvReader(deps, platform),
    deps.stepScriptTarget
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
  return {
    agent: matched.agent,
    pid: matched.row.pid,
    startToken,
    command: matched.row.command,
    ...(matched.exactArgv ? { exactArgv: matched.exactArgv } : {})
  }
}

async function resolveVerifiedTtyGroupForegroundAgentProofCore(
  rows: readonly ProcessTableRow[],
  foregroundPgid: number,
  deps: TtyGroupVerificationDeps,
  platform: NodeJS.Platform
): Promise<VerifiedForegroundProcessProof | null> {
  const candidate = await selectTtyGroupCandidate(rows, foregroundPgid, deps, platform)
  if (
    !candidate ||
    !(await verifyForegroundProcessAgentIdentity(candidate, { ...deps, platform }))
  ) {
    return null
  }
  // Another Step can join without changing the terminal's foreground group number.
  const freshRows = await deps.readFreshSnapshot()
  const fresh =
    freshRows && (await selectTtyGroupCandidate(freshRows, foregroundPgid, deps, platform))
  return fresh && sameForegroundCandidate(candidate, fresh)
    ? verifiedForegroundProcessProof(fresh.agent, platform, fresh.pid, fresh.startToken)
    : null
}

export async function resolveVerifiedTtyGroupForegroundAgentProof(
  rows: readonly ProcessTableRow[],
  foregroundPgid: number,
  deps: TtyGroupVerificationDeps
): Promise<VerifiedForegroundProcessProof | null> {
  if (deps.deadlineMs !== undefined && Date.now() >= deps.deadlineMs) {
    return null
  }
  const platform = deps.platform ?? process.platform
  const pending = resolveVerifiedTtyGroupForegroundAgentProofCore(
    rows,
    foregroundPgid,
    deps,
    platform
  ).catch(() => null)
  return await waitForCallerDeadline(pending, deps.deadlineMs)
}

export async function resolveVerifiedWindowsForegroundAgentProof(
  rows: readonly WindowsProcessRow[],
  rootPid: number,
  deps: ForegroundIdentityVerificationDeps = {}
): Promise<VerifiedForegroundProcessProof | null> {
  const index = getProcessTableIndex(rows)
  const root = index.byPid.get(rootPid)
  if (!root) {
    return null
  }
  const candidates = collectDescendantsFromIndex(index, rootPid)
  const readConsole =
    deps.readConsoleAttachedProcessIds ??
    ((memberPid: number) => readWindowsConsoleAttachedProcessIds(memberPid))
  const needsVerification = (row: WindowsProcessRow) =>
    matchVerificationAgentInCommand(row.command, 'win32', deps.stepScriptTarget) !== null
  const consoleProcessIds = await readPaneConsoleProcessIds(
    rootPid,
    {
      candidates,
      anchorRow: null,
      ...(root.creationTimeMs !== undefined ? { rootCreationTimeMs: root.creationTimeMs } : {})
    },
    needsVerification,
    readConsole
  ).catch(() => null)
  if (!consoleProcessIds) {
    return null
  }
  const attached = candidates.filter((row) => consoleProcessIds.has(row.pid))
  const matched = selectVerificationRow(attached, 'win32', deps.stepScriptTarget)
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
  if (!confirmedConsole?.has(candidate.pid)) {
    return null
  }
  // A new console member may have joined after the process table or the first console read.
  const considered = new Set(attached.map((row) => row.pid))
  for (const pid of confirmedConsole) {
    if (pid === rootPid || considered.has(pid)) {
      continue
    }
    const member = index.byPid.get(pid)
    if (!member?.command || member.command === member.name || needsVerification(member)) {
      return null
    }
  }
  return verifiedForegroundProcessProof(matched.agent, 'win32', candidate.pid, candidate.startToken)
}

/** @internal - tests need an isolated static identity cache between cases. */
export function _resetForegroundAgentIdentityCache(): void {
  _resetLocalExecutableStaticIdentityCache()
}
