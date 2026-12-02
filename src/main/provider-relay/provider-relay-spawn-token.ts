import { readFile } from 'node:fs/promises'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { spawnTokenFromEnvironBlock } from '../runtime/agent-session/ownership/agent-session-spawn-token-readback'

/** One token read in flight per chat and relay, however many asks overlap it. */
const tokenReads = new Map<string, { relayId: string; read: Promise<string | null> }>()

async function readSpawnToken(pid: number): Promise<string | null> {
  if (process.platform !== 'linux') {
    return null
  }
  return readFile(`/proc/${pid}/environ`, 'utf-8').then(spawnTokenFromEnvironBlock, () => null)
}

export function sharedProviderRelaySpawnTokenRead(
  chatKey: string,
  info: ProviderRelayInfo
): Promise<string | null> {
  const inFlight = tokenReads.get(chatKey)
  if (inFlight?.relayId === info.relayId) {
    return inFlight.read
  }
  const entry = {
    relayId: info.relayId,
    read: info.pid !== null && info.exit === null ? readSpawnToken(info.pid) : Promise.resolve(null)
  }
  tokenReads.set(chatKey, entry)
  void entry.read.finally(() => {
    if (tokenReads.get(chatKey) === entry) {
      tokenReads.delete(chatKey)
    }
  })
  return entry.read
}
