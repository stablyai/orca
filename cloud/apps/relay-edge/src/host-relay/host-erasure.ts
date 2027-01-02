// Emptying the object: an erasure of the host, and the daily sweep of one whose host never arrived
// or left long ago.
import { RelayCredentialStore } from '../../../relay/src/credentials/credential-store'
import { edgeConfig, type Env } from '../env'
import { metric } from '../metrics'
import type { ControlSockets } from './control-sockets'
import type { HostDatabase } from './host-database'
import type { HostOwnership } from './host-ownership'
import type { SweepSchedule } from './sweep-schedule'

// Left alone by an erasure of the host held here, not mid-move (HostAdmin.erase), and kept by a repeat
// erase and the sweep's wipe of the emptied object: its credentials lived only in this
// object, so every resume token for it is dead and /v1/resolve can refuse it (401, as the legacy
// director answers an erased host) instead of a retry phones poll forever. Inert once the host is
// pushed again (DirectorPlacement.verify reads it only on an object holding no assignment).
const ERASED_KEY = 'erased'

type ErasureNeeds = {
  sockets: Pick<ControlSockets, 'all'>
  database: Pick<HostDatabase, 'store'>
  ownership: Pick<HostOwnership, 'prune'>
  sweepSchedule: Pick<SweepSchedule, 'save'>
  // Everything that remembers stored values between events.
  memory: readonly { forget(): void }[]
}

export class HostErasure {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: Env,
    private readonly needs: ErasureNeeds
  ) {}

  async marked(): Promise<boolean> {
    return (await this.storage.get<boolean>(ERASED_KEY)) === true
  }

  // Every byte of the object goes but, when asked for, the bare erased marker (no user data).
  async wipe(markErased: boolean): Promise<void> {
    await this.storage.deleteAlarm()
    await this.storage.deleteAll()
    for (const cache of this.needs.memory) {
      cache.forget()
    }
    if (markErased) {
      await this.storage.put(ERASED_KEY, true)
    }
  }

  // Daily, object backend: the credential store's own expiry cleanup (the cells run it from the
  // director), and a wipe of an object whose host never arrived or left more than the retention ago.
  async sweep(now: number): Promise<'swept' | 'wiped'> {
    const { sockets, database, ownership, sweepSchedule } = this.needs
    const config = edgeConfig(this.env)
    const assignment = database.store.assignment()
    const left =
      assignment === null ||
      (assignment.cellId !== config.cellId &&
        now - (database.store.assignmentUpdatedAt() ?? now) >= config.leftRetentionMs)
    if (left && sockets.all().length === 0) {
      await this.wipe(assignment === null && (await this.marked()))
      metric(this.env, 'sweep', 1, 'wiped')
      return 'wiped'
    }
    await new RelayCredentialStore(database.store.database, () => now).cleanup()
    await ownership.prune(now)
    await sweepSchedule.save(now + config.sweepIntervalMs)
    metric(this.env, 'sweep', 1, 'swept')
    return 'swept'
  }
}
