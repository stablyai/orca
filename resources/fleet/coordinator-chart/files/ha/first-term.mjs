// The first HA term may start on a volume a single coordinator used (replica 0 keeps that PVC when HA is turned
// on). Until a term has seeded the replica store from it, that volume is the only copy: nothing may clear it, and
// only replica 0 (which holds it) may lead.
import { readdir, rm } from 'node:fs/promises'

export const SEEDED_ANNOTATION = 'orca.coordinator/seeded'

/** True once a term shipped its databases and state to the store: from then on a leader restores from there. */
export function isSeeded(stateSecret) {
  return stateSecret?.metadata?.annotations?.[SEEDED_ANNOTATION] === 'true'
}

/** StatefulSet ordinal from the pod name (`<set>-<n>`); null when it has none. */
export function ordinalOf(podName) {
  const match = /-(\d+)$/.exec(podName ?? '')
  return match ? Number(match[1]) : null
}

/** Before the store is seeded only replica 0 leads: another replica's empty volume must not become the copy. */
export function mayLead({ seeded, podName }) {
  return seeded || ordinalOf(podName) === 0
}

/** A standby (or a new leader) drops its local copy only when the store holds a newer one to restore. */
export async function prepareUserData(dir, { seeded }) {
  if (!seeded) {
    return 'kept'
  }
  for (const name of await readdir(dir).catch(() => [])) {
    await rm(`${dir}/${name}`, { recursive: true, force: true })
  }
  return 'cleared'
}
