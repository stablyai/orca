import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  isWslHookRelayConnectionId,
  WSL_HOOK_RELAY_CONNECTION_PREFIX
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import {
  blockedWslDistroForPath,
  runAsWslUserAct,
  wslDistroForPath
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { wslGatedAccess } from '../transcript-filesystem/wsl-transcript-fs-access'
import { WSL_TRANSCRIPT_RUNNING_LEASE_MS } from '../transcript-filesystem/wsl-transcript-running-admission'
import { parseSubagentTranscriptSessionId } from '../../../shared/agent-session/subagents/pi-family-subagent-transcript'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import {
  nativeChatTranscriptPathOnExecutionHost,
  parseSshTranscriptPath
} from '../transcript-filesystem/ssh-transcript-path'

type HookRow = Pick<AgentStatusIpcPayload, 'connectionId' | 'providerSession'> &
  Partial<Pick<AgentStatusIpcPayload, 'subagents'>>

/** The distro an opened chat's transcript lives in: its UNC path, else the WSL relay that reported it. */
export function nativeChatTranscriptDistro(
  statusRows: readonly HookRow[],
  sessionId: string,
  transcriptPath: string | undefined
): string | null {
  if (transcriptPath && parseSshTranscriptPath(transcriptPath)) {
    return null
  }
  const fromPath = transcriptPath ? wslDistroForPath(transcriptPath) : null
  if (fromPath || process.platform !== 'win32') {
    return fromPath
  }
  const relay = statusRows.find(
    (row) => row.providerSession?.id === sessionId && isWslHookRelayConnectionId(row.connectionId)
  )?.connectionId
  return relay ? relay.slice(WSL_HOOK_RELAY_CONNECTION_PREFIX.length) || null : null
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
  const lookupPath =
    transcriptPath ??
    statusRows.find(
      (row) =>
        row.providerSession?.id === subagent.parentSessionId && row.providerSession.transcriptPath
    )?.providerSession?.transcriptPath
  return nativeChatTranscriptDistro(statusRows, subagent.parentSessionId, lookupPath) ?? undefined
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
