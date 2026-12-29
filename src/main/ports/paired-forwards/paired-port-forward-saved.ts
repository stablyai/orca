import type { PortForwardEntry } from '#shared/remote-runtime/ssh/ssh-types'
import type { RestoredPortForwardMove } from '#shared/remote-runtime/host-catalog/runtime-environment-port-forward-channel'
import {
  readPairedServerSavedPortForwards,
  type PairedSavedPortForwardSource,
  type PairedServerSavedPortForwards
} from '#shared/remote-runtime/host-catalog/paired-server-saved-port-forwards'
import { persistedStore } from '../../ssh/application/ssh-application-context'
import { pairedPortForwardSession } from './paired-port-forward-sessions'
import {
  forwardKey,
  nextSavedPortForwards,
  type ForwardMapping
} from '../../ssh/port-forwarding/saved-port-forward-list'

// Moves wait here until a window takes them; a person who never looks needs only the latest few.
const MAX_PENDING_MOVES = 32

export type PairedPortForwardStore = {
  all: () => Readonly<Record<string, unknown>>
  set: (environmentId: string, record: PairedServerSavedPortForwards | null) => void
}

let store: PairedPortForwardStore | null = null
let onReplaced: ((environmentId: string) => void) | undefined
let pendingMoves: RestoredPortForwardMove[] = []

export function setPairedPortForwardStore(
  next: PairedPortForwardStore | null,
  notifyReplaced: (environmentId: string) => void
): void {
  store = next
  onReplaced = notifyReplaced
}

export function savedPairedPortForwardEnvironmentIds(): string[] {
  return Object.keys(store?.all() ?? {})
}

export function savedPairedPortForwards(
  environmentId: string
): PairedServerSavedPortForwards | null {
  const raw = store?.all()[environmentId]
  return raw === undefined ? null : readPairedServerSavedPortForwards(raw)
}

/** Every paired server's and SSH host's saved local ports, left for their own forwards even while
 *  that host is offline. */
export function savedForwardLocalPorts(): Set<number> {
  return new Set([
    ...savedPairedPortForwardEnvironmentIds().flatMap(
      (id) => savedPairedPortForwards(id)?.forwards.map((forward) => forward.localPort) ?? []
    ),
    // Every persisted target, including a suspended recipe VM's the SSH list leaves out.
    ...(persistedStore?.getSshTargets() ?? []).flatMap((target) =>
      (target.portForwards ?? []).map((forward) => forward.localPort)
    )
  ])
}

export function forgetSavedPairedPortForwards(environmentId: string): void {
  store?.set(environmentId, null)
}

/** Mappings removed or replaced, then the new forward and who made it. */
export type SavedForwardChange = [
  dropped?: readonly ForwardMapping[],
  created?: { entry: ForwardMapping; source: PairedSavedPortForwardSource }
]

/** Saves the server's live forwards and keeps saved ones not open now, minus `dropped`. A forward
 *  saved for another host key is replaced, never merged. `created` names who made a new forward. */
export function savePairedPortForwards(
  environmentId: string,
  hostKey: string | undefined,
  active: readonly PortForwardEntry[],
  ...[dropped = [], created]: SavedForwardChange
): void {
  const existing = savedPairedPortForwards(environmentId)
  const key = hostKey ?? existing?.hostKeyFingerprint
  if (!store || !key) {
    return
  }
  const sameHost = existing?.hostKeyFingerprint === key
  const kept = sameHost ? existing.forwards : []
  // A live forward keeps the source saved for its mapping; nextSavedPortForwards rebuilds it without one.
  const sources = new Map(kept.map((forward) => [forwardKey(forward), forward.source]))
  if (created) {
    sources.set(forwardKey(created.entry), created.source)
  }
  // A forward restored onto another local port carries the source of the saved one it replaced.
  const movedSources = new Map(
    dropped.map((forward) => [remoteKey(forward), sources.get(forwardKey(forward))])
  )
  const saved = active.filter((forward) => pairedPortForwardSession(forward.id) === undefined)
  const forwards = nextSavedPortForwards(saved, kept, dropped).map((forward) => {
    const source = sources.get(forwardKey(forward)) ?? movedSources.get(remoteKey(forward))
    return source ? { ...forward, source } : forward
  })
  const marker = sameHost && existing.mirroredLinkForwardsDropped
  store.set(
    environmentId,
    forwards.length > 0 || marker
      ? {
          hostKeyFingerprint: key,
          forwards,
          ...(marker ? { mirroredLinkForwardsDropped: true } : {})
        }
      : null
  )
}

const remoteKey = (forward: ForwardMapping): string => `${forward.remoteHost}:${forward.remotePort}`

/** Replaces the saved record as is; for a one-time migration that leaves live forwards alone. */
export function replaceSavedPairedPortForwards(
  environmentId: string,
  record: PairedServerSavedPortForwards
): void {
  store?.set(environmentId, record)
  onReplaced?.(environmentId)
}

export function recordRestoredPortForwardMove(
  environmentId: string,
  saved: ForwardMapping,
  localPort: number
): void {
  const move = {
    environmentId,
    remotePort: saved.remotePort,
    previousLocalPort: saved.localPort,
    localPort
  }
  pendingMoves = [...pendingMoves, move].slice(-MAX_PENDING_MOVES)
}

/** Restored forwards that moved to another port here since the last take; each is returned once. */
export function takeRestoredPairedPortForwardMoves(): RestoredPortForwardMove[] {
  const moves = pendingMoves
  pendingMoves = []
  return moves
}

export function restoredPairedPortForwardMovesPending(): boolean {
  return pendingMoves.length > 0
}
