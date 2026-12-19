import { posix, win32 } from 'node:path'
import {
  deriveOmpSubagentTranscriptPath,
  isSafeSubagentFileStem,
  isWindowsTranscriptPath,
  normalizeSubagentTranscriptPath,
  parseSubagentTranscriptSessionId
} from '../../../shared/agent-session/subagents/pi-family-subagent-transcript'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isWslHookRelayConnectionId } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'

// Encode connection and file in the engine’s single path string so local files cannot answer remote reads.
const SSH_TRANSCRIPT_PATH_PREFIX = 'orca-ssh-transcript:'

export type SshTranscriptLocation = { connectionId: string; remotePath: string }

export function toSshTranscriptPath(connectionId: string, remotePath: string): string {
  return `${SSH_TRANSCRIPT_PATH_PREFIX}${encodeURIComponent(connectionId)}:${remotePath}`
}

export function parseSshTranscriptPath(path: string): SshTranscriptLocation | null {
  if (!path.startsWith(SSH_TRANSCRIPT_PATH_PREFIX)) {
    return null
  }
  const rest = path.slice(SSH_TRANSCRIPT_PATH_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator <= 0) {
    return null
  }
  return {
    connectionId: decodeURIComponent(rest.slice(0, separator)),
    remotePath: rest.slice(separator + 1)
  }
}

type HookRow = Pick<AgentStatusIpcPayload, 'connectionId' | 'providerSession'> &
  Partial<Pick<AgentStatusIpcPayload, 'subagents'>>

export function nativeChatTranscriptPathOnExecutionHost(
  statusRows: readonly HookRow[],
  sessionId: string,
  transcriptPath: string | undefined
): string | undefined {
  // Only host hook evidence may mint remote paths; client-provided forms cannot attest files.
  const requested =
    transcriptPath && !parseSshTranscriptPath(transcriptPath) ? transcriptPath : undefined
  const subagent = parseSubagentTranscriptSessionId(sessionId)
  if (subagent) {
    return subagentTranscriptPathOnExecutionHost(statusRows, subagent, requested)
  }
  const rows = statusRows.filter(
    (row) => row.providerSession?.id === sessionId && row.providerSession.transcriptPath
  )
  // Exact path attestation chooses the host; stale paths fall back to SSH.
  const row =
    rows.find((candidate) => candidate.providerSession?.transcriptPath === requested) ??
    rows.find(isSshRow)
  const remotePath = row?.providerSession?.transcriptPath
  return row && isSshRow(row) && remotePath
    ? toSshTranscriptPath(row.connectionId, remotePath)
    : requested
}

function subagentTranscriptPathOnExecutionHost(
  statusRows: readonly HookRow[],
  subagent: { parentSessionId: string; subagentId: string },
  requested: string | undefined
): string | undefined {
  if (!isSafeSubagentFileStem(subagent.subagentId)) {
    return undefined
  }
  const rows = statusRows.filter((row) => row.providerSession?.id === subagent.parentSessionId)
  const normalizedRequested = normalizeSubagentTranscriptPath(requested)
  const row =
    (normalizedRequested
      ? findAttestingSubagentRow(rows, subagent.subagentId, normalizedRequested)
      : undefined) ??
    rows.find((candidate) => rowOwnsSubagent(candidate, subagent.subagentId)) ??
    rows.find(isSshRow)
  if (!row || !isSshRow(row)) {
    return requested
  }
  const attestedRequested =
    normalizedRequested && rowAttestsSubagentPath(row, subagent.subagentId, normalizedRequested)
      ? normalizedRequested
      : undefined
  const remotePath =
    normalizeSubagentTranscriptPath(
      row.subagents?.find((entry) => entry.id === subagent.subagentId)?.transcriptPath
    ) ??
    attestedRequested ??
    deriveOmpSubagentTranscriptPath(row.providerSession?.transcriptPath, subagent.subagentId) ??
    `/${subagent.subagentId}.jsonl`
  return toSshTranscriptPath(row.connectionId, remotePath)
}

function rowHasExactSubagentPath(row: HookRow, subagentId: string, requestedPath: string): boolean {
  return (
    row.subagents?.some(
      (entry) =>
        entry.id === subagentId &&
        normalizeSubagentTranscriptPath(entry.transcriptPath) === requestedPath
    ) ?? false
  )
}

export function rowOwnsSubagent(row: HookRow, subagentId: string): boolean {
  return row.subagents?.some((entry) => entry.id === subagentId) ?? false
}

function rowContainsSubagentPath(row: HookRow, subagentId: string, requestedPath: string): boolean {
  const parentPath = normalizeSubagentTranscriptPath(row.providerSession?.transcriptPath)
  if (
    !parentPath ||
    isWindowsTranscriptPath(requestedPath) !== isWindowsTranscriptPath(parentPath)
  ) {
    return false
  }
  if (deriveOmpSubagentTranscriptPath(parentPath, subagentId) === requestedPath) {
    return true
  }
  const pathOps = isWindowsTranscriptPath(parentPath) ? win32 : posix
  const stemDir = pathOps.join(
    pathOps.dirname(parentPath),
    pathOps.basename(parentPath, pathOps.extname(parentPath))
  )
  const rel = pathOps.relative(pathOps.resolve(stemDir), pathOps.resolve(requestedPath))
  return (
    rel !== '' && rel !== '..' && !rel.startsWith(`..${pathOps.sep}`) && !pathOps.isAbsolute(rel)
  )
}

function rowAttestsSubagentPath(row: HookRow, subagentId: string, requestedPath: string): boolean {
  return (
    rowHasExactSubagentPath(row, subagentId, requestedPath) ||
    rowContainsSubagentPath(row, subagentId, requestedPath)
  )
}

/** Prefer exact child-path match, then owner stem match, before stem containment alone. */
export function findAttestingSubagentRow<Row extends HookRow>(
  rows: readonly Row[],
  subagentId: string,
  requestedPath: string
): Row | undefined {
  return (
    rows.find((row) => rowHasExactSubagentPath(row, subagentId, requestedPath)) ??
    rows.find(
      (row) =>
        rowOwnsSubagent(row, subagentId) && rowContainsSubagentPath(row, subagentId, requestedPath)
    ) ??
    rows.find((row) => rowContainsSubagentPath(row, subagentId, requestedPath))
  )
}

function isSshRow(row: HookRow): row is HookRow & { connectionId: string } {
  return row.connectionId ? !isWslHookRelayConnectionId(row.connectionId) : false
}
