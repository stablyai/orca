import {
  sameRuntimeHostRegistration,
  type CatalogEnvironment
} from '../../../store/slices/runtime-status/runtime-environment-peer-replacement'
import { sharedBotHostFor } from '../../hosts/shared-bot-hosts/shared-bot-host-catalog'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

export type RuntimeEnvironmentRegistration = Readonly<{ revision: number }>

const registrations = new Map<string, RuntimeEnvironmentRegistration>()
type Machine = CatalogEnvironment & { registration: RuntimeEnvironmentRegistration }
const machines = new Map<string, Machine>()
// The next proof can skip a pending registration. Never lend it to an operation started there.
const unprovenRegistrations = new WeakSet<RuntimeEnvironmentRegistration>()
// Pairings proven to continue the same machine: old revision → the revision that replaced it.
const continuedRevisionsByEnvironmentId = new Map<string, Map<number, number>>()
// Re-pairs whose host identity is not decided yet: id → the pairing they may continue.
const pendingContinuationByEnvironmentId = new Map<string, number>()
// Revisions retired for an id: a captured pairing must never continue one just by number reuse.
// Scoped to the registration that retirement created, so a later registration is a new question.
const retiredRevisionsByEnvironmentId = new Map<
  string,
  Map<number, RuntimeEnvironmentRegistration>
>()
// Registration objects retired as another machine, however later registrations number them.
const retiredRegistrations = new Set<RuntimeEnvironmentRegistration>()
type EnvironmentLifetime = {
  signal: AbortSignal
  firstRegistration?: RuntimeEnvironmentRegistration
}
const lifetimes = new Map<string, EnvironmentLifetime & { retire: () => void }>()
const retirementListeners = new Set<(environmentIds: readonly string[]) => void>()
const revisionChangeListeners = new Set<(environmentIds: readonly string[]) => void>()
const publicationListeners = createListenerSet()

export type RuntimeEnvironmentContinuity = {
  /** Ids now naming a different machine. */
  retired: readonly string[]
  /** Re-pairs proven to be the same machine (same registration and host key). */
  sameHost: readonly { id: string; fromRevision: number; toRevision: number }[]
  /** Re-pairs not yet proven either way, with the pairing they may continue. */
  pending?: readonly { id: string; fromRevision: number }[]
}

export function replaceRuntimeEnvironmentRevisions(
  environments: readonly CatalogEnvironment[],
  continuity: RuntimeEnvironmentContinuity = { retired: [], sameHost: [] }
): void {
  const previous = new Map(registrations)
  const nextIds = new Set(environments.map((environment) => environment.id))
  const retired = new Set([
    ...continuity.retired,
    ...[...previous.keys()].filter((id) => !nextIds.has(id))
  ])
  for (const id of retired) {
    machines.delete(id)
    continuedRevisionsByEnvironmentId.delete(id)
    const retired = previous.get(id)
    if (retired) {
      retiredRegistrations.add(retired)
    }
    lifetimes.get(id)?.retire()
  }
  // Fence old transports before publishing replacement credentials so retries cannot authenticate to another machine.
  if (retired.size > 0) {
    for (const listener of retirementListeners) {
      listener([...retired])
    }
    for (const id of retired) {
      lifetimes.delete(id)
    }
  }
  for (const { id, fromRevision, toRevision } of continuity.sameHost) {
    if (fromRevision === toRevision || retired.has(id)) {
      continue
    }
    const continued = continuedRevisionsByEnvironmentId.get(id) ?? new Map<number, number>()
    continued.set(fromRevision, toRevision)
    continuedRevisionsByEnvironmentId.set(id, continued)
  }
  pendingContinuationByEnvironmentId.clear()
  for (const { id, fromRevision } of continuity.pending ?? []) {
    if (nextIds.has(id) && !retired.has(id)) {
      pendingContinuationByEnvironmentId.set(id, fromRevision)
    }
  }
  const rotations = continuity.sameHost.length
    ? new Map(continuity.sameHost.map((rotation) => [rotation.id, rotation]))
    : undefined
  registrations.clear()
  for (const environment of environments) {
    const { id } = environment
    const previousRegistration = previous.get(id)
    const revision = environment.pairingRevision ?? environment.createdAt
    const registration =
      previousRegistration?.revision === revision && !retired.has(id)
        ? previousRegistration
        : { revision }
    registrations.set(id, registration)
    const machine = machines.get(id)
    const proof = rotations?.get(id)
    const pending = pendingContinuationByEnvironmentId.get(id)
    if (pending !== undefined) {
      unprovenRegistrations.add(registration)
    } else if (proof) {
      unprovenRegistrations.delete(registration)
    }
    const { createdAt, hostKeyFingerprint, orcadDeployment } = environment
    if (
      !machine ||
      machine.createdAt !== createdAt ||
      ((machine.orcadDeployment || orcadDeployment) &&
        !sameRuntimeHostRegistration(machine, environment)) ||
      (machine.hostKeyFingerprint &&
        hostKeyFingerprint &&
        machine.hostKeyFingerprint !== hostKeyFingerprint) ||
      (machine.registration !== registration &&
        pending !== machine.registration.revision &&
        !(proof?.fromRevision === machine.registration.revision && proof.toRevision === revision))
    ) {
      machines.set(id, { id, createdAt, hostKeyFingerprint, orcadDeployment, registration })
    } else {
      if (pending === undefined) {
        machine.registration = registration
      }
      // A restored WSL backup can keep its pairing under another GUID. Retain the first known ID.
      machine.hostKeyFingerprint ??= hostKeyFingerprint
      if (orcadDeployment?.kind === 'wsl' && orcadDeployment.distroId) {
        machine.orcadDeployment = orcadDeployment
      }
    }
    const lifetime = lifetimes.get(id)
    if (lifetime) {
      lifetime.firstRegistration ??= registration
    }
  }
  // A retired id keeps its number but names another machine; remember the registration it
  // became, so a pairing captured at that number cannot pass as continuity to it.
  for (const id of retired) {
    const retiredRevision = previous.get(id)?.revision
    const registration = registrations.get(id)
    if (retiredRevision !== undefined && registration) {
      const byRevision =
        retiredRevisionsByEnvironmentId.get(id) ?? new Map<number, RuntimeEnvironmentRegistration>()
      byRevision.set(retiredRevision, registration)
      retiredRevisionsByEnvironmentId.set(id, byRevision)
    }
  }
  const changed = [...previous].flatMap(([id, { revision }]) =>
    retired.has(id) || registrations.get(id)?.revision === revision ? [] : [id]
  )
  if (changed.length > 0) {
    for (const listener of revisionChangeListeners) {
      listener(changed)
    }
  }
  publicationListeners.notify()
}

/** Fires after the registry is populated, including removed or newly registered environments. */
export const onRuntimeEnvironmentRevisionsPublished = publicationListeners.subscribe

/** Spans initial hydration and proved rotations, even for operations without an active listener. */
export function runtimeEnvironmentLifetime(id: string): Readonly<EnvironmentLifetime> {
  let lifetime = lifetimes.get(id)
  if (!lifetime) {
    const controller = new AbortController()
    lifetime = { signal: controller.signal, retire: () => controller.abort() }
    lifetimes.set(id, lifetime)
  }
  return lifetime
}

/** Fires, before the new revisions are published, with ids removed or now naming another machine. */
export function onRuntimeEnvironmentsRetired(
  listener: (environmentIds: readonly string[]) => void
): () => void {
  retirementListeners.add(listener)
  return () => retirementListeners.delete(listener)
}

/** Fires with the ids still present whose saved pairing moved. */
export function onRuntimeEnvironmentRevisionsChanged(
  listener: (environmentIds: readonly string[]) => void
): () => void {
  revisionChangeListeners.add(listener)
  return () => revisionChangeListeners.delete(listener)
}

// A shared agent's host has no saved pairing to fence: main routes it over its share, whatever the
// revision, and it is gone when the share is.
const SHARED_BOT_HOST_REVISION = 0

export function getRuntimeEnvironmentRevision(environmentId: string): number | undefined {
  return (
    registrations.get(environmentId)?.revision ??
    (sharedBotHostFor({ kind: 'environment', environmentId })
      ? SHARED_BOT_HOST_REVISION
      : undefined)
  )
}

/** A host's revision as its catalog row gives it, or a shared agent's host's (which has no row). */
export function listedRuntimeEnvironmentRevision(
  environment: { createdAt: number; pairingRevision?: number } | undefined,
  environmentId: string,
  isSharedHost: (environmentId: string) => boolean = (id) =>
    sharedBotHostFor({ kind: 'environment', environmentId: id }) !== null
): number | undefined {
  return environment
    ? (environment.pairingRevision ?? environment.createdAt)
    : isSharedHost(environmentId)
      ? SHARED_BOT_HOST_REVISION
      : undefined
}

/** Identity survives equal-revision publications, but never removal or a pairing transition. */
export function getRuntimeEnvironmentRegistration(
  environmentId: string
): RuntimeEnvironmentRegistration | undefined {
  return registrations.get(environmentId)
}

/** A pending rotation can finish a pinned RPC. A later operation must wait for proof. */
export function captureRuntimeEnvironmentMachine(id: string) {
  const machine = machines.get(id)
  const registration = registrations.get(id)
  const isCurrent = () => machines.get(id) === machine
  return {
    isCurrent,
    isProven: () =>
      registration !== undefined &&
      isCurrent() &&
      !unprovenRegistrations.has(registration) &&
      !pendingContinuationByEnvironmentId.has(id)
  }
}

/**
 * The registrations `environmentIds` hold right now. A publisher takes this in the same turn it
 * publishes, so a later publication (even of an equal revision after a removal) cannot lend it its identity.
 */
export function snapshotRuntimeEnvironmentRegistrations(
  environmentIds: readonly string[]
): ReadonlyMap<string, RuntimeEnvironmentRegistration> {
  return new Map(
    environmentIds.flatMap((id) => {
      const registration = registrations.get(id)
      return registration ? [[id, registration] as const] : []
    })
  )
}

/** Selected catalog projection also changes when a pending host key is proved at the same revision. */
export function runtimeEnvironmentContinuityStamp(environmentId: string): string {
  return JSON.stringify([
    getRuntimeEnvironmentRevision(environmentId),
    pendingContinuationByEnvironmentId.get(environmentId)
  ])
}

/**
 * The newest pairing proven to be the same machine as `revision`. A holder of an older pairing may
 * follow a same-host rotation, but never a re-pair whose host identity is different or unresolved.
 */
export function resolveContinuedRuntimeEnvironmentRevision(
  environmentId: string,
  revision: number | undefined
): number | undefined {
  if (revision === undefined) {
    return getRuntimeEnvironmentRevision(environmentId)
  }
  const continued = continuedRevisionsByEnvironmentId.get(environmentId)
  let current = revision
  const seen = new Set<number>()
  while (continued?.has(current) && !seen.has(current)) {
    seen.add(current)
    current = continued.get(current) ?? current
  }
  return current
}

/** True while a re-pair that may continue `revision` is still waiting for its host identity. */
export function isRuntimeEnvironmentContinuationPending(
  environmentId: string,
  revision: number | undefined
): boolean {
  return (
    revision !== undefined && pendingContinuationByEnvironmentId.get(environmentId) === revision
  )
}

/** Whether `revision` named this id before a retirement as another machine; a later proof can still continue it. */
export function isRuntimeEnvironmentRevisionRetired(
  environmentId: string,
  revision: number | undefined
): boolean {
  const record =
    revision === undefined
      ? undefined
      : retiredRevisionsByEnvironmentId.get(environmentId)?.get(revision)
  return record !== undefined && record === registrations.get(environmentId)
}

/** Whether this registration object was retired as another machine, at any later revision. */
export function isRuntimeEnvironmentRegistrationRetired(
  registration: RuntimeEnvironmentRegistration | undefined
): boolean {
  return registration !== undefined && retiredRegistrations.has(registration)
}

export function captureRuntimeEnvironmentRequestRevision(
  environmentId: string,
  expectedRevision?: number
): number | undefined {
  // Why: callers capture before awaits so a same-id re-pair cannot retarget their request.
  return expectedRevision ?? getRuntimeEnvironmentRevision(environmentId)
}

/** The pairing a host was checked under; a write is not sent to a host re-paired since. */
export type IntegrationHostWritePin = { expectedEnvironmentPairingRevision: number | undefined }
