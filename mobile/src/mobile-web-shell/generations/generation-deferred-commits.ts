import type { ActiveGeneration, StagedGeneration } from './generation-store'

// A mounted page reading its host's active build.
export type GenerationHold = {
  release(): void
  // The page's answer for one resume round; any page unsafe clears every answer for the host.
  answer(round: number, safe: boolean): void
  // The app left the foreground: every answer for the host is stale.
  withdraw(): void
}

// How a held page reloads, how to ask its host's pages again in a fresh round right before that, and the
// latest round any page was asked.
export type GenerationReader = { swap(): void; askAgain(): number; latestRound(): number }

type Reader = GenerationReader & { answered: number | null }
// The latest round heard for a host, whether it still counts, and the round asked to confirm it.
type HostRound = { round: number; open: boolean; confirming: number | null }

// Whether this page may fetch a build for a deferred commit.
export type UpdateClaim =
  | { readonly kind: 'claimed'; readonly release: () => void }
  // A verified stage of this build already waits to commit.
  | { readonly kind: 'already-staged' }
  // An earlier commit of this build failed on this phone; restaging would fail the same way.
  | { readonly kind: 'refused' }

// What the commit attempt of a waiting stage did; null when nothing could commit.
export type UnreadCommit = { readonly committed: string } | { readonly failed: string } | null

// A failed deferred commit still owed to a shell; the persisted record is the durable evidence.
export type CommitIncident = { readonly id: number; readonly failedBuildId: string }

// The activation was proven before cleanup of the stage itself failed; the stage is not a failed build.
export class StageCleanupAfterActivationError extends Error {
  constructor(readonly active: ActiveGeneration) {
    super('the committed build is active but its stage could not be removed')
  }
}

// Stages waiting for their host's pages to stop reading the active build, which commit deletes first.
export type DeferredCommits = {
  // Release when the page stops reading; its swap reopens it so the waiting stage can commit.
  hold(hostKey: string, reader: GenerationReader): GenerationHold
  // Returns a waiting stage this one replaced in another directory, for the caller to delete.
  defer(staged: StagedGeneration): StagedGeneration | null
  // Commits the waiting stage when no page reads this host's build. A stage that fails is discarded and refused:
  // restaging the same build would fail again and reload every page on each resume. `discard` is the one
  // extra delete and resolves whether the stage is gone.
  commitUnread(
    hostKey: string,
    commit: (staged: StagedGeneration) => Promise<unknown>,
    discard: (stage: StagedGeneration) => Promise<boolean>
  ): Promise<UnreadCommit>
  // A page fetching it first is waited out, so it downloads once; both maps are read again after every wait.
  claim(hostKey: string, buildId: string): Promise<UpdateClaim>
  // Forgets the stage waiting for this host, and returns it.
  drop(hostKey: string): StagedGeneration | null
  // The stage waiting for this host, left in place.
  waitingFor(hostKey: string): StagedGeneration | null
  // At most one per host; a newer failure replaces the older one. Stage cleanup never retires one.
  noteIncident(hostKey: string, failedBuildId: string): CommitIncident
  incident(hostKey: string): CommitIncident | null
  // Retire only the named incident, so a late acknowledgement cannot remove a newer one.
  ackIncident(hostKey: string, id: number): void
  // A commit reached activation for the host, or its cache was deleted.
  retireIncident(hostKey: string): void
}

export function createDeferredCommits(): DeferredCommits {
  const readers = new Map<string, Set<Reader>>()
  const rounds = new Map<string, HostRound>()
  const refused = new Map<string, string>()
  const waiting = new Map<string, StagedGeneration>()
  const fetching = new Map<string, Promise<void>>()
  const incidents = new Map<string, CommitIncident>()
  let incidentSeq = 0
  const drop = (hostKey: string): StagedGeneration | null => {
    const found = waiting.get(hostKey)
    if (found === undefined) {
      return null
    }
    waiting.delete(hostKey)
    return found
  }
  return {
    hold: (hostKey, given) => {
      const reader: Reader = { ...given, answered: null }
      const held = readers.get(hostKey) ?? new Set<Reader>()
      readers.set(hostKey, held.add(reader))
      // Answers to every round asked so far are void, including ones still on their way.
      const forget = (): void => {
        const closed = Math.max(rounds.get(hostKey)?.round ?? -1, reader.latestRound())
        rounds.set(hostKey, { round: closed, open: false, confirming: null })
        held.forEach((each) => (each.answered = null))
      }
      return {
        release: () => {
          held.delete(reader)
        },
        withdraw: forget,
        answer: (round, safe) => {
          if (!safe) {
            return forget()
          }
          const host = rounds.get(hostKey)
          const stale =
            host !== undefined && (round < host.round || (round === host.round && !host.open))
          if (!held.has(reader) || stale) {
            return
          }
          if (host?.round !== round) {
            held.forEach((each) => (each.answered = null))
            const confirming = host?.confirming === round ? round : null
            rounds.set(hostKey, { round, open: true, confirming })
          }
          reader.answered = round
          // A reload commits nothing while another page still reads the build, so all of them go together or none does.
          if (!waiting.has(hostKey) || ![...held].every((each) => each.answered === round)) {
            return
          }
          const current = rounds.get(hostKey)
          // Covered pages answer late, so ask every page once more right before reloading any.
          if (current !== undefined && current.confirming !== round) {
            current.confirming = reader.askAgain()
            return
          }
          const swapping = [...held]
          forget()
          swapping.forEach((each) => each.swap())
        }
      }
    },
    defer: (staged) => {
      const replaced = drop(staged.hostKey)
      waiting.set(staged.hostKey, staged)
      return replaced?.directory === staged.directory ? null : replaced
    },
    claim: async (hostKey, buildId) => {
      const key = `${hostKey}/${buildId}`
      // The page fetching it may leave, fail, stage or be refused before it settles, so check both again.
      for (;;) {
        if (refused.get(hostKey) === buildId) {
          return { kind: 'refused' }
        }
        if (waiting.get(hostKey)?.buildId === buildId) {
          return { kind: 'already-staged' }
        }
        const first = fetching.get(key)
        if (first === undefined) {
          break
        }
        await first
      }
      // A different build offered since forgets the old refusal.
      refused.delete(hostKey)
      let settle = (): void => {}
      fetching.set(key, new Promise<void>((resolve) => (settle = resolve)))
      return {
        kind: 'claimed',
        release: () => {
          fetching.delete(key)
          settle()
        }
      }
    },
    commitUnread: async (hostKey, commit, discard) => {
      const staged = (readers.get(hostKey)?.size ?? 0) > 0 ? null : drop(hostKey)
      if (staged === null) {
        return null
      }
      try {
        await commit(staged)
        return { committed: staged.buildId }
      } catch (error) {
        // Exactly one extra delete either way; the store registers a stage it could not remove.
        await discard(staged)
        if (error instanceof StageCleanupAfterActivationError) {
          return { committed: error.active.buildId }
        }
        refused.set(hostKey, staged.buildId)
        return { failed: staged.buildId }
      }
    },
    drop,
    waitingFor: (hostKey) => waiting.get(hostKey) ?? null,
    noteIncident: (hostKey, failedBuildId) => {
      const noted = { id: ++incidentSeq, failedBuildId }
      incidents.set(hostKey, noted)
      return noted
    },
    incident: (hostKey) => incidents.get(hostKey) ?? null,
    ackIncident: (hostKey, id) => {
      if (incidents.get(hostKey)?.id === id) {
        incidents.delete(hostKey)
      }
    },
    retireIncident: (hostKey) => {
      incidents.delete(hostKey)
    }
  }
}
