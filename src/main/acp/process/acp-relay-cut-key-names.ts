import {
  RELAY_CUT_KEY_MAX_CHARS,
  RELAY_CUT_KEYS_MAX,
  RELAY_CUT_KEYS_OVERFLOW
} from '../../daemon/protocol/daemon-provider-relay-protocol'

/** `last`: its latest chunk's seq, so the ones streamed last are kept and named. */
export type AcpRelayItem = { session?: string; child: boolean; last?: number }
/** The tag a continuation puts before a moved message's id (`relay:<relay>:<seq>:`). */
export const CONTINUED_ID = /^relay:[^:]*:\d+:/

/**
 * The cut keys for messages a replay would split, keyed as the continuation keys them (a moved
 * id names its original). Only a session's latest few can resume, so those streamed last are named,
 * at most `perSessionCap` per session and within the daemon's cap; past that the overflow key says
 * more were split, and a reattach moves every item it meets.
 */
export function acpCutKeyNames(
  named: [string, AcpRelayItem & { seq?: number }][],
  perSessionCap: number,
  carriedOverflow: boolean
): string[] {
  const last = ([, item]: [string, AcpRelayItem & { seq?: number }]) => item.last ?? item.seq ?? 0
  named.sort((a, b) => last(b) - last(a))
  const keys = new Set<string>()
  const perSession = new Map<string | undefined, number>()
  let overflow = false
  for (const [id, item] of named) {
    const key = JSON.stringify([item.session, id.replace(CONTINUED_ID, '')])
    if (keys.has(key)) {
      continue
    }
    const count = perSession.get(item.session) ?? 0
    if (
      count >= perSessionCap ||
      keys.size >= RELAY_CUT_KEYS_MAX - 1 ||
      key.length > RELAY_CUT_KEY_MAX_CHARS
    ) {
      overflow = true
      continue
    }
    perSession.set(item.session, count + 1)
    keys.add(key)
  }
  return overflow || carriedOverflow ? [...keys, RELAY_CUT_KEYS_OVERFLOW] : [...keys]
}

/** Records a cut entry within `cap`; returns true when the cap refused it so the caller flags overflow. */
export function recordBoundedCut<T>(
  map: Map<string, T>,
  id: string,
  value: T,
  cap: number
): boolean {
  if (map.has(id) || map.size < cap) {
    map.set(id, value)
    return false
  }
  return true
}

/** Moves a session's cut entries between maps within `cap`; returns true if any could not move. */
export function moveBoundedSessionCuts(
  from: Map<string, AcpRelayItem>,
  to: Map<string, AcpRelayItem>,
  cap: number,
  session?: string,
  except?: string
): boolean {
  let overflow = false
  for (const [id, item] of from) {
    if (item.session !== session || id === except) {
      continue
    }
    if (to.has(id) || to.size < cap) {
      from.delete(id)
      to.set(id, item)
    } else {
      overflow = true
    }
  }
  return overflow
}

export function addBoundedCutChild(set: Set<string>, child: string, cap: number): boolean {
  if (set.has(child) || set.size < cap) {
    set.add(child)
    return false
  }
  return true
}

/** What the app's end of an agent turn leaves of its `open` messages, not a child session's, which
 *  go on past it: every id, and as cuts those among `latest`, which may still stream. */
export function endedTurnCuts(
  open: readonly ReadonlyMap<string, AcpRelayItem>[],
  latest: ReadonlySet<string>,
  cap: number
): { ids: Set<string>; resumable: Map<string, AcpRelayItem> } {
  const ids = new Set<string>()
  const resumable = new Map<string, AcpRelayItem>()
  for (const items of open) {
    for (const [id, { session, child, last }] of items) {
      if (child || ids.size >= cap) {
        continue
      }
      ids.add(id)
      if (latest.has(id)) {
        resumable.set(id, { session, child, last })
      }
    }
  }
  return { ids, resumable }
}

export function applyInheritedCuts(input: {
  cuts: readonly { session: string; id: string; child: boolean; resumes: boolean }[]
  overflow: boolean
  savedThrough: number
  openChildren: readonly string[]
  cap: number
  isKnown: (id: string) => boolean
  pausedCuts: Map<string, AcpRelayItem>
  /** Takes those that may resume though their turn is over, all but a child session's. */
  resumable: Set<string>
  overflowChildren: Set<string>
  retire: (id: string, item: AcpRelayItem) => void
}): boolean {
  let carriedOverflow = input.overflow
  for (const { session, id, child, resumes } of input.cuts) {
    if (input.isKnown(id)) {
      continue
    }
    if (resumes) {
      if (!child) {
        input.resumable.add(id)
      }
      if (
        recordBoundedCut(
          input.pausedCuts,
          id,
          { session, child, last: input.savedThrough },
          input.cap
        )
      ) {
        carriedOverflow = true
      }
    } else {
      input.retire(id, { session, child, last: input.savedThrough })
    }
  }
  for (const child of input.overflow ? input.openChildren : []) {
    if (addBoundedCutChild(input.overflowChildren, child, input.cap)) {
      carriedOverflow = true
    }
  }
  return carriedOverflow
}
