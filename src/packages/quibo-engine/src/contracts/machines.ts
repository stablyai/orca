import type { Actor, Id, Machine } from './records'

export type MachineRegistration = Pick<Machine, 'name' | 'kind'>

export type MachineReport = Partial<
  Pick<Machine, 'version' | 'secretNames' | 'blockedReason' | 'maxConcurrent'>
>

/** Made by the app after the system confirmed that the owner is there. */
export type OwnerProof = { issuedAt: string; signature: string }

export type MachineService = {
  list: (actor: Actor) => Promise<Machine[]>
  get: (actor: Actor, machineId: Id) => Promise<Machine>
  /** New machines have run agents off. */
  register: (actor: Actor, registration: MachineRegistration) => Promise<Machine>
  /** Plaintext is returned once; only its hash is stored. */
  issueToken: (actor: Actor, machineId: Id) => Promise<{ token: string }>
  revokeToken: (actor: Actor, machineId: Id) => Promise<void>
  /** `ownerProof` lets the computer's own token turn it off; its key comes from `setOwnerKey`. */
  setRunAgents: (
    actor: Actor,
    machineId: Id,
    on: boolean,
    ownerProof?: OwnerProof
  ) => Promise<Machine>
  /** Public half (Ed25519, base64 SPKI) of the key the app on that computer keeps sealed. */
  setOwnerKey: (actor: Actor, machineId: Id, publicKey: string) => Promise<void>
  /** Leaves every list and loses its token; its history stays. It can only come back as a new machine. */
  remove: (actor: Actor, machineId: Id) => Promise<void>
  seen: (actor: Actor, machineId: Id, report: MachineReport) => Promise<Machine>
}

export type Authenticator = {
  /** Null for an unknown or revoked token. */
  authenticate: (token: string) => Promise<Actor | null>
}
