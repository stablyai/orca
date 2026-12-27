// Whether the host answers through a front door (front-door-director.ts): not while the director is
// taking it away.
import { edgeConfig, type Env } from '../env'
import { verifiesHere } from '../verify'
import type { HostDatabase } from './host-database'

// Set when the director drains or exports the host (it is taking the host away), cleared by its
// next assignment of the host. While set, the front door confirms nothing (front-door-director.ts):
// a desktop or phone that cannot reach the director must not undo a move by coming straight back.
const FRONT_DOOR_HOLD_KEY = 'frontDoorHold'

export class FrontDoorHold {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: Env,
    private readonly database: Pick<HostDatabase, 'pushed' | 'store'>
  ) {}

  // The director's drain or export of the host: hold the front door until its next assignment.
  // Never on an object that holds no host (a drain must not give it storage).
  async hold(): Promise<void> {
    if (this.database.pushed()) {
      await this.storage.put(FRONT_DOOR_HOLD_KEY, true)
    }
  }

  // Read first, so an assignment that finds no hold (the steady state) writes nothing.
  async release(): Promise<void> {
    if (
      this.database.pushed() &&
      (await this.storage.get<boolean>(FRONT_DOOR_HOLD_KEY)) !== undefined
    ) {
      await this.storage.delete(FRONT_DOOR_HOLD_KEY)
    }
  }

  // A host placed here by the director, not moving away (frozen) and not being taken away (held).
  // 'held': the director is taking the host away (reported apart, so a stuck hold is visible).
  async answers(relayHostId: string): Promise<'yes' | 'not_here' | 'held'> {
    const { backend, cellId } = edgeConfig(this.env)
    if (
      backend !== 'object' ||
      !this.database.pushed() ||
      !verifiesHere(this.database.store, cellId, relayHostId)
    ) {
      return 'not_here'
    }
    return (await this.storage.get<boolean>(FRONT_DOOR_HOLD_KEY)) === true ? 'held' : 'yes'
  }
}
