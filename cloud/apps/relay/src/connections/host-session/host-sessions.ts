import type { HostSession } from './host-session.js'
import { hostSessionKey, type RelayIdentityKey } from './host-session-context.js'

// Hosts whose highest generation is remembered; insertion order is age order. A host evicted
// here is long gone, so its successor restarting low meets no late leave.
const GENERATION_FLOOR_MAX_HOSTS = 100_000

// The cell's one session per host.
export class HostSessions {
  private readonly sessions = new Map<string, HostSession>()
  // The highest generation each host has had on this cell, kept after its session leaves the map.
  private readonly generationFloors = new Map<string, number>()

  get(identity: RelayIdentityKey): HostSession | null {
    return this.at(hostSessionKey(identity.userId, identity.relayHostId))
  }

  at(key: string): HostSession | null {
    return this.sessions.get(key) ?? null
  }

  isCurrent(session: HostSession): boolean {
    return this.sessions.get(session.key) === session
  }

  all(): Iterable<HostSession> {
    return this.sessions.values()
  }

  add(session: HostSession): void {
    this.sessions.set(session.key, session)
    this.recordGenerationFloor(session.key, session.generation)
  }

  remove(session: HostSession): void {
    if (this.isCurrent(session)) {
      this.sessions.delete(session.key)
    }
  }

  generationFloor(key: string): number {
    return this.generationFloors.get(key) ?? 0
  }

  hasActiveControl(identity: RelayIdentityKey): boolean {
    const session = this.get(identity)
    return (
      session !== null &&
      session.state === 'active' &&
      session.socket !== null &&
      session.socket.readyState === session.socket.OPEN
    )
  }

  counts(): { controls: number; splices: number; pendingSplices: number } {
    let controls = 0
    let splices = 0
    let pendingSplices = 0
    for (const session of this.sessions.values()) {
      const socket = session.socket
      if (
        socket !== null &&
        socket.readyState === socket.OPEN &&
        (session.state === 'active' || session.state === 'drain-only')
      ) {
        controls++
      }
      splices += session.connections.spliceCount
      pendingSplices += session.connections.pendingCount
    }
    return { controls, splices, pendingSplices }
  }

  private recordGenerationFloor(key: string, generation: number): void {
    this.generationFloors.delete(key)
    this.generationFloors.set(key, generation)
    if (this.generationFloors.size > GENERATION_FLOOR_MAX_HOSTS) {
      const oldest = this.generationFloors.keys().next().value
      if (oldest !== undefined) {
        this.generationFloors.delete(oldest)
      }
    }
  }
}
