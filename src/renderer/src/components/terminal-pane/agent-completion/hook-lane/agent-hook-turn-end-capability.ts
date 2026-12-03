import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  isRemoteRuntimePtyId,
  parseRemoteRuntimePtyId
} from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import '../../../../../../shared/remote-runtime/protocol/protocol-version'
import { AGENT_STATUS_TURN_END_RUNTIME_CAPABILITY } from '../../../../../../shared/terminal/runtime-policy/terminal-runtime-capabilities'
import type { HostTurnEndFacts } from '../../../../../../shared/agent-status/contracts/agent-status-types'

function environmentStampsTurnEnds(environmentId: string | null | undefined): boolean {
  const entry = environmentId ? readRuntimeStatuses().get(environmentId) : undefined
  return (
    lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(
      AGENT_STATUS_TURN_END_RUNTIME_CAPABILITY
    ) === true
  )
}

// Older paired hosts lack turn-end stamps; local/WSL relay uses this build, while unbound PTYs remain unknown unless proven by a verified runtime host.
function ptyHostStampsTurnEnds(
  ptyId: string | null | undefined,
  connectionId?: string | null
): boolean {
  if (ptyId) {
    if (!isRemoteRuntimePtyId(ptyId)) {
      return true
    }
    return environmentStampsTurnEnds(parseRemoteRuntimePtyId(ptyId)?.environmentId)
  }
  if (typeof connectionId === 'string' && connectionId.length > 0) {
    const parsed = parseExecutionHostId(connectionId)
    if (parsed?.kind === 'runtime') {
      return environmentStampsTurnEnds(parsed.environmentId)
    }
  }
  return false
}

export type HookTurnEndEvidence = 'identified' | 'ambiguous' | 'legacy'

/** Gate pane turn-end behavior by bound-host evidence: identified gives hook authority, ambiguous retains title authority, and legacy/unbound preserves main behavior. */
export function hookTurnEndEvidence(
  ptyId: string | null | undefined,
  row: Pick<HostTurnEndFacts, 'turnEndDisposition'> | undefined,
  connectionId?: string | null
): HookTurnEndEvidence {
  const disposition = row?.turnEndDisposition
  return disposition && ptyHostStampsTurnEnds(ptyId, connectionId) ? disposition : 'legacy'
}
