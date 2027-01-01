// Who holds the host. The first account placed here owns the object; another account asking for the
// same host only records a claim. The claim takes the host over, voiding the earlier account's data,
// once its desktop proves the host key (ControlHandshake.onProof). Until then the owner's row, devices
// and epoch are neither changed nor told to anyone.
import type { AssignBody, DeviceRow } from '../admin'
import type { DirectorAsk } from '../director-assign'
import { directorConfig } from '../director-config'
import { edgeConfig, type Env } from '../env'
import { metric } from '../metrics'
import { userIndexOps } from '../user-index'
import { DIRECTOR_URL_KEY } from './director-placement'
import type { FrontDoorHold } from './front-door-hold'
import type { HostDatabase } from './host-database'
import type { UserIndexQueue } from './user-index-queue'

// Object KV, so no schema change: a rolled-back Worker still opens the object.
const OWNER_CLAIMS_KEY = 'ownerClaims'
export const OWNER_CLAIM_TTL_MS = 5 * 60_000
const OWNER_CLAIMS_MAX = 8

type OwnerClaim = {
  assignmentEpoch: number
  claimedAt: number
  // Null for a legacy push: that director answers the epoch from its own row and never pushes again.
  expiresAt: number | null
  // The URL a native ask was answered; absent for a legacy push.
  cellUrl?: string
  devices: DeviceRow[]
}
type OwnerClaims = Record<string, OwnerClaim>

type OwnershipNeeds = {
  database: Pick<HostDatabase, 'store' | 'assignmentWritten'>
  userIndex: Pick<UserIndexQueue, 'indexedOwner' | 'queue'>
  frontDoor: Pick<FrontDoorHold, 'release'>
}

const live = (claim: OwnerClaim, now: number) => claim.expiresAt === null || claim.expiresAt > now

export class HostOwnership {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: Env,
    private readonly needs: OwnershipNeeds
  ) {}

  // A native ask. The epoch comes from the clock, never from the owner's row: it says nothing about
  // the owner, and is still above it, since an epoch gains less than one a second.
  async claim({ userId, cellUrl }: DirectorAsk, now = Date.now()): Promise<number> {
    const claims = await this.read()
    const earlier = claims[userId]
    const repeated = earlier !== undefined && earlier.cellUrl === cellUrl && live(earlier, now)
    const assignmentEpoch = repeated
      ? earlier.assignmentEpoch
      : Math.max(Math.floor(now / 1000), (earlier?.assignmentEpoch ?? 0) + 1)
    await this.save(claims, userId, {
      assignmentEpoch,
      claimedAt: now,
      expiresAt: now + OWNER_CLAIM_TTL_MS,
      cellUrl,
      devices: []
    })
    return assignmentEpoch
  }

  // A legacy director's push onto this cell.
  async claimPushed(body: AssignBody, now = Date.now()): Promise<void> {
    await this.save(await this.read(), body.userId, {
      assignmentEpoch: body.assignmentEpoch,
      claimedAt: now,
      expiresAt: null,
      devices: body.devices ?? []
    })
  }

  // Whether the account's legacy push still waits here for its desktop's proof.
  async awaitsProof(userId: string): Promise<boolean> {
    return (await this.read())[userId]?.expiresAt === null
  }

  // Hello: may this account go on to prove the host key at this epoch?
  async admits(userId: string, assignmentEpoch: number): Promise<boolean> {
    return (await this.claimAt(userId, assignmentEpoch)) !== null
  }

  // The host key is proven: hands the host over if the account only claimed it. False when the
  // account neither owns nor claims the host any more.
  async settle(
    userId: string,
    relayHostId: string,
    assignmentEpoch: number | undefined
  ): Promise<boolean> {
    const { backend, cellId } = edgeConfig(this.env)
    if (backend !== 'object') {
      return true
    }
    const { database, userIndex, frontDoor } = this.needs
    const current = database.store.assignment()
    if (current?.userId === userId) {
      return true
    }
    const claim = assignmentEpoch === undefined ? null : await this.claimAt(userId, assignmentEpoch)
    if (!claim) {
      return false
    }
    // Only storage calls from here on, so the transfer and what follows from it commit together.
    if (directorConfig(this.env)) {
      const owners = [await userIndex.indexedOwner(), current?.userId]
      await userIndex.queue(relayHostId, userId, userIndexOps(userId, owners))
    }
    database.store.transferTo(
      { userId, relayHostId, cellId, assignmentEpoch: claim.assignmentEpoch },
      claim.devices
    )
    database.assignmentWritten()
    if (claim.cellUrl !== undefined) {
      await this.storage.put(DIRECTOR_URL_KEY, claim.cellUrl)
    }
    await this.forget(userId)
    await frontDoor.release()
    metric(this.env, 'director', 1, 'owner_transferred')
    return true
  }

  async forget(userId: string): Promise<void> {
    const { [userId]: claim, ...rest } = await this.read()
    if (claim) {
      await this.write(rest)
    }
  }

  async prune(now: number): Promise<void> {
    const claims = await this.read()
    const kept = Object.entries(claims).filter(([, claim]) => live(claim, now))
    if (kept.length < Object.keys(claims).length) {
      await this.write(Object.fromEntries(kept))
    }
  }

  // Not while the owner is being moved away: its export must stay what the director stores.
  private async claimAt(userId: string, assignmentEpoch: number): Promise<OwnerClaim | null> {
    if (edgeConfig(this.env).backend !== 'object' || this.needs.database.store.frozen()) {
      return null
    }
    const claim = (await this.read())[userId]
    return claim?.assignmentEpoch === assignmentEpoch && live(claim, Date.now()) ? claim : null
  }

  private async read(): Promise<OwnerClaims> {
    return (await this.storage.get<OwnerClaims>(OWNER_CLAIMS_KEY)) ?? {}
  }

  // Keeps the newest claims; a legacy one, which cannot be asked for again, outlasts native ones.
  private async save(claims: OwnerClaims, userId: string, claim: OwnerClaim): Promise<void> {
    const others = Object.entries(claims)
      .filter(([id, other]) => id !== userId && live(other, claim.claimedAt))
      .sort(
        ([, a], [, b]) =>
          Number(b.expiresAt === null) - Number(a.expiresAt === null) || b.claimedAt - a.claimedAt
      )
      .slice(0, OWNER_CLAIMS_MAX - 1)
    await this.write(Object.fromEntries([...others, [userId, claim]]))
  }

  private async write(claims: OwnerClaims): Promise<void> {
    if (Object.keys(claims).length === 0) {
      await this.storage.delete(OWNER_CLAIMS_KEY)
      return
    }
    await this.storage.put(OWNER_CLAIMS_KEY, claims)
  }
}
