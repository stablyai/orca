import type { RemoteServerUpdateRestartImpact } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import type { HostOrcaRestartImpact } from './host-orca-update'
import { updaterRestartImpactRead } from './host-orca-update-operations'
import { connectedClient, STATUS_READ_TIMEOUT_MS } from './host-orca-update-transport'

/** What a restart of the computer would stop, as it says now; unknown when it can't say. */
export async function readHostOrcaRestartImpact(
  connections: RpcClientContextValue,
  hostId: string
): Promise<Exclude<HostOrcaRestartImpact, { state: 'loading' }>> {
  try {
    const client = connectedClient(connections, hostId)
    const impact = updaterRestartImpactRead.interpret(
      await updaterRestartImpactRead.request(client, undefined, {
        timeoutMs: STATUS_READ_TIMEOUT_MS
      })
    )
    return { state: 'ready', impact }
  } catch {
    return { state: 'unknown' }
  }
}

// Chats and SSH terminals are listed one by one; in-process terminals only as a count.
function namedKeys(impact: RemoteServerUpdateRestartImpact): string[] {
  return [
    ...impact.chats.map((chat) => `chat:${chat.sessionId}`),
    ...(impact.plainSshTerminals ?? []).map((terminal) => `ssh:${terminal.targetId}`)
  ]
}

/** True when everything `next` would stop was already on the confirm the user accepted. */
export function restartImpactShown(
  shown: HostOrcaRestartImpact | null,
  next: Exclude<HostOrcaRestartImpact, { state: 'loading' }>
): boolean {
  // An unknown confirm already warned that what Orca runs itself stops.
  if (shown?.state === 'unknown') {
    return true
  }
  if (shown?.state !== 'ready' || next.state !== 'ready') {
    return false
  }
  const listed = new Set(namedKeys(shown.impact))
  return (
    namedKeys(next.impact).every((key) => listed.has(key)) &&
    next.impact.terminalPtyIds.length <= shown.impact.terminalPtyIds.length
  )
}

/** Identity of one followed update: compared by reference, never read. */
export type RestartImpactOwner = Record<string, never>

// Restart-impact reads per followed update, the sheet's and Restart's recheck in one sequence.
const impactReads = new WeakMap<RestartImpactOwner, number>()

/** Numbers a restart-impact read for this update's owner. */
export function startImpactRead(owner: RestartImpactOwner): number {
  const readNumber = (impactReads.get(owner) ?? 0) + 1
  impactReads.set(owner, readNumber)
  return readNumber
}

/** Whether no read for this owner started after this one. */
export function newestImpactRead(owner: RestartImpactOwner, readNumber: number): boolean {
  return impactReads.get(owner) === readNumber
}
