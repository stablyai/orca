import { worktreeIdentityKey } from '#shared/worktree/id'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { WslMoveDriverDeps } from '../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'

type Quiesce = WslMoveDriverDeps['quiesce']
type SleepProps = Pick<
  EventProps<'wsl_move'>,
  'unproven_chats_bucket' | 'sleep_tries_bucket' | 'late_sleep_ends_bucket'
>

function countBucket(count: number): '1' | '2_5' | 'gte_6' {
  return count === 1 ? '1' : count <= 5 ? '2_5' : 'gte_6'
}

function triesBucket(tries: number): NonNullable<SleepProps['sleep_tries_bucket']> {
  return tries === 1 ? '1' : tries === 2 ? '2' : tries === 3 ? '3' : 'gte_4'
}

/** Counts what one move's Sleeps ran into; only the buckets leave, never an id. */
export function observeWslMoveSleeps(quiesce: Quiesce): {
  quiesce: Quiesce
  props: () => SleepProps
} {
  // By id: a move sleeps its chats twice, and again after a failure.
  const unprovenChats = new Set<string>()
  // A pause that failed is tried again; the next pause of the same move starts over.
  let tries = 0
  let mostTries = 0
  let failed = false
  // By identity: a move lists one workspace under each spelling of its path.
  const lateEndsBefore = new Map<string, { id: string; before: number }>()
  const lateEnds = (id: string): number => quiesce.lateSleepEnds?.(id) ?? 0

  return {
    quiesce: {
      ...quiesce,
      sleepWorkspaces: async (workspaceIds, pausedIds) => {
        tries = failed ? tries + 1 : 1
        mostTries = Math.max(mostTries, tries)
        failed = false
        for (const id of workspaceIds) {
          const key = worktreeIdentityKey(id)
          if (!lateEndsBefore.has(key)) {
            lateEndsBefore.set(key, { id, before: lateEnds(id) })
          }
        }
        const slept = await quiesce.sleepWorkspaces(workspaceIds, pausedIds)
        slept.unprovenChatIds?.forEach((id) => unprovenChats.add(id))
        failed = slept.failedWorktreeIds.length > 0
        return slept
      }
    },
    props: () => {
      let endedLate = 0
      for (const { id, before } of lateEndsBefore.values()) {
        endedLate += lateEnds(id) - before
      }
      return {
        ...(unprovenChats.size > 0
          ? { unproven_chats_bucket: countBucket(unprovenChats.size) }
          : {}),
        ...(mostTries > 0 ? { sleep_tries_bucket: triesBucket(mostTries) } : {}),
        ...(endedLate > 0 ? { late_sleep_ends_bucket: countBucket(endedLate) } : {})
      }
    }
  }
}
