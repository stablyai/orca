import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  isWslHookRelayConnectionId,
  WSL_HOOK_RELAY_CONNECTION_PREFIX
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import {
  normalizeWindowsTranscriptPath,
  toWindowsWslPath
} from '../../../shared/file-access/wsl-paths'
import {
  blockedWslDistroForPath,
  runAsWslUserAct,
  wslDistroForPath
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { wslGatedAccess } from '../transcript-filesystem/wsl-transcript-fs-access'
import { WSL_TRANSCRIPT_RUNNING_LEASE_MS } from '../transcript-filesystem/wsl-transcript-running-admission'
import {
  normalizeSubagentTranscriptPath,
  parseSubagentTranscriptSessionId
} from '../../../shared/agent-session/subagents/pi-family-subagent-transcript'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import {
  nativeChatTranscriptPathOnExecutionHost,
  parseSshTranscriptPath,
  rowAttestsSubagentPath
} from '../transcript-filesystem/ssh-transcript-path'
import { needsWslHostTranslation } from './host-readable-transcript-path'

type HookRow = Pick<AgentStatusIpcPayload, 'connectionId' | 'providerSession'> &
  Partial<Pick<AgentStatusIpcPayload, 'subagents'>>

function wslRelayDistro(row: HookRow): string | null {
  const { connectionId } = row
  if (!connectionId || !isWslHookRelayConnectionId(connectionId)) {
    return null
  }
  return connectionId.slice(WSL_HOOK_RELAY_CONNECTION_PREFIX.length) || null
}

function wslDistroFromTranscriptPath(path: string | undefined): string | null {
  const trimmed = path?.trim()
  if (!trimmed || parseSshTranscriptPath(trimmed)) {
    return null
  }
  return wslDistroForPath(normalizeWindowsTranscriptPath(trimmed))
}

function rowWslDistro(row: HookRow, subagentId?: string): string | null {
  const fromRelay = wslRelayDistro(row)
  if (fromRelay) {
    return fromRelay
  }
  if (row.connectionId) {
    return null
  }
  const childPath = subagentId
    ? row.subagents?.find((entry) => entry.id === subagentId)?.transcriptPath
    : undefined
  return (
    wslDistroFromTranscriptPath(childPath) ??
    wslDistroFromTranscriptPath(row.providerSession?.transcriptPath)
  )
}

function isHostLocalRow(row: HookRow): boolean {
  if (row.connectionId) {
    return false
  }
  const trimmed = row.providerSession?.transcriptPath?.trim()
  if (!trimmed) {
    return true
  }
  if (parseSshTranscriptPath(trimmed)) {
    return false
  }
  const normalized = normalizeWindowsTranscriptPath(trimmed)
  return !wslDistroForPath(normalized) && !needsWslHostTranslation(normalized)
}

/** The distro an opened chat's transcript lives in: its UNC path, else the WSL relay that reported it. */
export function nativeChatTranscriptDistro(
  statusRows: readonly HookRow[],
  sessionId: string,
  transcriptPath: string | undefined
): string | null {
  const trimmedPath = transcriptPath?.trim() || undefined
  if (trimmedPath && parseSshTranscriptPath(trimmedPath)) {
    return null
  }
  const normalizedPath = trimmedPath ? normalizeWindowsTranscriptPath(trimmedPath) : undefined
  const fromPath = normalizedPath ? wslDistroForPath(normalizedPath) : null
  if (fromPath || process.platform !== 'win32') {
    return fromPath
  }
  // Host-local Windows paths (drive letters, non-WSL UNC) must not fall back to a WSL relay row.
  if (normalizedPath && !needsWslHostTranslation(normalizedPath)) {
    return null
  }
  const matchingRows = statusRows.filter((row) => row.providerSession?.id === sessionId)
  const wslRows = matchingRows.filter((row) => isWslHookRelayConnectionId(row.connectionId))
  if (wslRows.length === 0) {
    return null
  }
  if (normalizedPath) {
    const exactRow = matchingRows.find(
      (row) => row.providerSession?.transcriptPath?.trim() === normalizedPath
    )
    return exactRow ? rowWslDistro(exactRow) : wslRelayDistro(wslRows[0])
  }
  if (matchingRows.some(isHostLocalRow)) {
    return null
  }
  return wslRelayDistro(wslRows[0])
}

/** Attested WSL distro for a subagent session from its path or matching parent WSL relay row. */
export function nativeChatSubagentWslDistro(
  statusRows: readonly HookRow[],
  sessionId: string,
  transcriptPath: string | undefined
): string | undefined {
  const subagent = parseSubagentTranscriptSessionId(sessionId)
  if (!subagent) {
    return undefined
  }
  const trimmedPath = transcriptPath?.trim() || undefined
  if (trimmedPath && parseSshTranscriptPath(trimmedPath)) {
    return undefined
  }
  const normalizedPath = trimmedPath ? normalizeWindowsTranscriptPath(trimmedPath) : undefined
  const fromPath = normalizedPath ? wslDistroForPath(normalizedPath) : null
  if (fromPath || process.platform !== 'win32') {
    return fromPath ?? undefined
  }
  if (normalizedPath && !needsWslHostTranslation(normalizedPath)) {
    return undefined
  }
  const parentRows = statusRows.filter(
    (row) => row.providerSession?.id === subagent.parentSessionId
  )
  if (normalizedPath) {
    const normalizedSubagent = normalizeSubagentTranscriptPath(normalizedPath)
    const attestingRow = normalizedSubagent
      ? parentRows.find((row) =>
          rowAttestsSubagentPath(row, subagent.subagentId, normalizedSubagent)
        )
      : undefined
    if (attestingRow) {
      return rowWslDistro(attestingRow, subagent.subagentId) ?? undefined
    }
    const wslOwner = parentRows.find(
      (row) =>
        isWslHookRelayConnectionId(row.connectionId) &&
        row.subagents?.some((entry) => entry.id === subagent.subagentId)
    )
    if (wslOwner) {
      return wslRelayDistro(wslOwner) ?? undefined
    }
    return (
      nativeChatTranscriptDistro(parentRows, subagent.parentSessionId, normalizedPath) ?? undefined
    )
  }
  const ownerRows = parentRows.filter((row) =>
    row.subagents?.some((entry) => entry.id === subagent.subagentId)
  )
  if (ownerRows.length > 0) {
    if (ownerRows.some(isHostLocalRow)) {
      return undefined
    }
    return rowWslDistro(ownerRows[0], subagent.subagentId) ?? undefined
  }
  if (parentRows.some(isHostLocalRow)) {
    return undefined
  }
  const lookupPath = parentRows.find((row) => row.providerSession?.transcriptPath)?.providerSession
    ?.transcriptPath
  return nativeChatTranscriptDistro(parentRows, subagent.parentSessionId, lookupPath) ?? undefined
}

/**
 * Opening or paging a chat is a user act: start its stopped distro so the gated transcript reads
 * that follow can run (E9). Later watch and poll reads stay background and never start it.
 */
export async function wakeNativeChatTranscriptDistro(distro: string | null): Promise<void> {
  if (
    !distro ||
    !(await blockedWslDistroForPath('', distro, {
      leaseMs: WSL_TRANSCRIPT_RUNNING_LEASE_MS,
      fresh: true
    }))
  ) {
    return
  }
  // The read that follows reports any failure; this touch only has to start the distro.
  await runAsWslUserAct(distro, () => wslGatedAccess(toWindowsWslPath('/', distro), 'exact')).catch(
    () => {}
  )
}

/**
 * The host transcript path of a chat, and the start of its stopped WSL distro when `wake` (the user
 * opened or paged it; a restore or remount never does). `waking` is null when nothing starts.
 */
export function openNativeChatTranscript(
  sessionId: string,
  requestedPath: string | undefined,
  wake: boolean
): { transcriptPath: string | undefined; waking: Promise<void> | null; wslDistro?: string } {
  const subagent = parseSubagentTranscriptSessionId(sessionId)
  const lookupSessionId = subagent ? subagent.parentSessionId : sessionId
  const statusRows = agentHookServer.getProviderSessionSourceRowsForSessionId(lookupSessionId)
  const transcriptPath = nativeChatTranscriptPathOnExecutionHost(
    statusRows,
    sessionId,
    requestedPath
  )
  const wslDistro = subagent
    ? nativeChatSubagentWslDistro(statusRows, sessionId, transcriptPath)
    : undefined
  if (!wake) {
    return { transcriptPath, ...(wslDistro ? { wslDistro } : {}), waking: null }
  }
  const distro = subagent
    ? (wslDistro ?? null)
    : nativeChatTranscriptDistro(statusRows, sessionId, transcriptPath)
  return {
    transcriptPath,
    ...(wslDistro ? { wslDistro } : {}),
    waking: distro ? wakeNativeChatTranscriptDistro(distro) : null
  }
}
