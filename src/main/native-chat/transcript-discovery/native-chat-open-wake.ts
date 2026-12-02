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

type HookRow = Pick<AgentStatusIpcPayload, 'connectionId' | 'providerSession'>

/** The distro an opened chat's transcript lives in: its UNC path, else the WSL relay that reported it. */
export function nativeChatTranscriptDistro(
  statusRows: readonly HookRow[],
  sessionId: string,
  transcriptPath: string | undefined
): string | null {
  const fromPath = transcriptPath ? wslDistroForPath(transcriptPath) : null
  if (fromPath || process.platform !== 'win32') {
    return fromPath
  }
  const relay = statusRows.find(
    (row) => row.providerSession?.id === sessionId && isWslHookRelayConnectionId(row.connectionId)
  )?.connectionId
  return relay ? relay.slice(WSL_HOOK_RELAY_CONNECTION_PREFIX.length) || null : null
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
): { transcriptPath: string | undefined; waking: Promise<void> | null } {
  const subagent = parseSubagentTranscriptSessionId(sessionId)
  if (subagent) {
    const transcriptPath =
      requestedPath && !parseSshTranscriptPath(requestedPath) ? requestedPath : undefined
    if (!wake) {
      return { transcriptPath, waking: null }
    }
    const parentRows = agentHookServer.getProviderSessionSourceRowsForSessionId(
      subagent.parentSessionId
    )
    const parentTranscriptPath = parentRows.find(
      (row) =>
        row.providerSession?.id === subagent.parentSessionId && row.providerSession.transcriptPath
    )?.providerSession?.transcriptPath
    const distro = nativeChatTranscriptDistro(
      parentRows,
      subagent.parentSessionId,
      transcriptPath ?? parentTranscriptPath
    )
    return { transcriptPath, waking: distro ? wakeNativeChatTranscriptDistro(distro) : null }
  }
  const statusRows = agentHookServer.getProviderSessionSourceRowsForSessionId(sessionId)
  const transcriptPath = nativeChatTranscriptPathOnExecutionHost(
    statusRows,
    sessionId,
    requestedPath
  )
  const distro = wake ? nativeChatTranscriptDistro(statusRows, sessionId, transcriptPath) : null
  return { transcriptPath, waking: distro ? wakeNativeChatTranscriptDistro(distro) : null }
}
