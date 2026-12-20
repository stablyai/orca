import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'

const FOREIGN_PAIRED_BOT_HOST_PREFIX = 'paired-host:'

/** Synthetic executionHostId for bots aggregated from another directly paired host in a host screen's Bots section. */
export function toForeignPairedBotHostId(pairedHostId: string): ExecutionHostId {
  return toRuntimeExecutionHostId(`${FOREIGN_PAIRED_BOT_HOST_PREFIX}${pairedHostId}`)
}

/** Returns the paired host id if `hostId` came from another directly paired host, else null. */
export function parseForeignPairedBotHostId(hostId: ExecutionHostId | undefined): string | null {
  if (!hostId) {
    return null
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind !== 'runtime') {
    return null
  }
  if (!parsed.environmentId.startsWith(FOREIGN_PAIRED_BOT_HOST_PREFIX)) {
    return null
  }
  const pairedHostId = parsed.environmentId.slice(FOREIGN_PAIRED_BOT_HOST_PREFIX.length)
  return pairedHostId || null
}
