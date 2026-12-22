// A paired computer's answers as Home draws them: each computer's latest good answer, fresh or kept.
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { BotGroup } from '../../../../src/shared/bots/bot-group'
import type { KeptComputerAnswer, KeptComputerBots } from '../../bots/kept-computer-bots'
import { hostBotsKey } from '../../bots/host-bots-read'
import type { HomeComputerBots } from './home-bots-query'
import type { PhoneBot } from '../../bots/host-bots-operations'
import { bestServerCopies, sameServerCopy } from '../../worktree/execution-hosts/server-copy'

/** How Home holds a computer's answer: read on this connection, kept while it may answer again, or
 *  kept while it (or the route to it) is down. */
export type HomeComputerMode = 'live' | 'pending' | 'offline'

export type HomeComputerEntry = KeptComputerAnswer & {
  mode: HomeComputerMode
  /** A settled failure can still hold a kept answer, just like a read in progress. */
  readFailed?: true
}

export type HomeComputerProblem = 'update' | 'off' | 'unreachable' | 'failed' | 'discovery'

export function homeComputerProblem(
  entry: HomeComputerEntry,
  discoveryFailed: boolean
): HomeComputerProblem | null {
  const { answer } = entry
  const own = entry.executionHost === LOCAL_EXECUTION_HOST_ID
  // One failure for the server list, not a separate failure for each kept server.
  if (entry.readFailed) {
    return own || !discoveryFailed ? 'failed' : null
  }
  if (answer.kind === 'no-capability') {
    return 'update'
  }
  if (answer.kind === 'unreachable') {
    return 'unreachable'
  }
  if (answer.kind !== 'bots') {
    return null
  }
  if (!answer.enabled) {
    return 'off'
  }
  if (entry.mode === 'offline' && answer.bots.length === 0) {
    return 'unreachable'
  }
  return own && discoveryFailed ? 'discovery' : null
}

const succeeded = (entry: Pick<KeptComputerAnswer, 'answer'>): boolean =>
  entry.answer.kind === 'bots' || entry.answer.kind === 'no-capability'

/** Folds a fresh read into the kept record, computer by computer: a good answer replaces its computer's,
 *  a failed one leaves the last good one standing, and only a good relay inventory drops a server it no
 *  longer lists. Rooms whose read failed stay as they were. */
export function foldComputerRead(
  pairedHostId: string,
  kept: KeptComputerBots | undefined,
  read: HomeComputerBots
): {
  answers: KeptComputerAnswer[]
  entries: HomeComputerEntry[]
  groupsByKey: Record<string, readonly BotGroup[]>
  inventoryFailed: boolean
} {
  const inventoryKey = hostBotsKey(pairedHostId, 'relay-inventory')
  const inventoryFailed = read.answers.some((entry) => entry.key === inventoryKey)
  const keptByKey = new Map((kept?.answers ?? []).map((entry) => [entry.key, entry]))
  const answers: KeptComputerAnswer[] = []
  const entries: HomeComputerEntry[] = []
  const groupsByKey: Record<string, readonly BotGroup[]> = {}
  const seen = new Set<string>()
  const keepGroups = (key: string, sameInstall: boolean): void => {
    const fresh = read.groupsByKey[key]
    if (fresh !== undefined) {
      groupsByKey[key] = fresh
    } else if (sameInstall && kept?.groupsByKey[key] !== undefined) {
      groupsByKey[key] = kept.groupsByKey[key]
    }
  }
  for (const entry of read.answers) {
    if (entry.key === inventoryKey) {
      continue
    }
    seen.add(entry.key)
    const last = keptByKey.get(entry.key)
    // On a live read require exact installationId match; on a failed read keep cached data unless an explicit different id was reported.
    const sameInstall = !last || last.installationId === entry.installationId
    const canRetainOnFailure =
      last !== undefined &&
      (entry.installationId === undefined || last.installationId === entry.installationId)
    if (succeeded(entry)) {
      const fresh = { ...entry, readAt: read.readAt }
      answers.push(fresh)
      entries.push({ ...fresh, mode: 'live' })
      if (entry.answer.kind === 'bots') {
        keepGroups(entry.key, sameInstall)
      }
    } else if (canRetainOnFailure) {
      const retained = entry.serverLabel ? { ...last, serverLabel: entry.serverLabel } : last
      answers.push(retained)
      entries.push({
        ...retained,
        ...(entry.answer.kind === 'unreadable' ? { readFailed: true as const } : {}),
        mode: entry.answer.kind === 'unreachable' ? 'offline' : 'pending'
      })
      if (last.answer.kind === 'bots' && kept?.groupsByKey[last.key] !== undefined) {
        groupsByKey[last.key] = kept.groupsByKey[last.key]
      }
    } else {
      // Nothing to keep: the entry still says this computer can't be reached or read.
      entries.push({
        ...entry,
        readAt: read.readAt,
        mode: 'live',
        ...(entry.answer.kind === 'unreadable' ? { readFailed: true as const } : {})
      })
    }
  }
  if (inventoryFailed) {
    for (const last of kept?.answers ?? []) {
      if (!seen.has(last.key) && last.executionHost !== LOCAL_EXECUTION_HOST_ID) {
        answers.push(last)
        entries.push({ ...last, mode: 'pending', readFailed: true })
        if (last.answer.kind === 'bots' && kept?.groupsByKey[last.key] !== undefined) {
          groupsByKey[last.key] = kept.groupsByKey[last.key]
        }
      }
    }
  }
  return { answers, entries, groupsByKey, inventoryFailed }
}

/** A paired computer with no answer yet and nothing kept: Runs on still lists it, disabled. */
export function placeholderComputerEntry(
  pairedHostId: string,
  mode: 'pending' | 'offline',
  installationId?: string
): HomeComputerEntry {
  return {
    key: hostBotsKey(pairedHostId),
    pairedHostId,
    executionHost: LOCAL_EXECUTION_HOST_ID,
    ...(installationId ? { installationId } : {}),
    readAt: 0,
    answer: { kind: mode === 'offline' ? 'unreachable' : 'unreadable' },
    mode
  }
}

/** A computer with no fresh read: its kept answers, as they were or dimmed. */
export function keptComputerEntries(
  kept: KeptComputerBots,
  mode: Exclude<HomeComputerMode, 'live'>,
  ownInstallationId?: string
): HomeComputerEntry[] {
  return kept.answers.map((entry) => ({
    ...entry,
    ...(ownInstallationId && !entry.installationId && entry.key === hostBotsKey(entry.pairedHostId)
      ? { installationId: ownInstallationId }
      : {}),
    mode
  }))
}

const MODE_RANK: Record<HomeComputerMode, number> = { live: 2, pending: 1, offline: 0 }

/** One route per server copy (`bestServerCopies`), among routes already eligible: a good answer over a
 *  failed one, then a live one over a kept one, a direct pairing over a relay, one that passes New bot on
 *  (a relay only while its paired computer is live and takes one, as Runs on accepts), and the newest read. */
export function bestHomeRoutes(entries: readonly HomeComputerEntry[]): HomeComputerEntry[] {
  const relaysCreate = new Set(
    entries.flatMap((entry) =>
      entry.key === hostBotsKey(entry.pairedHostId) &&
      entry.mode === 'live' &&
      entry.answer.kind === 'bots' &&
      entry.answer.takesCreate
        ? [entry.pairedHostId]
        : []
    )
  )
  const creates = (entry: HomeComputerEntry): number =>
    entry.answer.kind === 'bots' &&
    entry.answer.takesCreate &&
    (entry.executionHost === LOCAL_EXECUTION_HOST_ID || relaysCreate.has(entry.pairedHostId))
      ? 1
      : 0
  const better = (a: HomeComputerEntry, b: HomeComputerEntry): boolean => {
    const aOk = succeeded(a)
    const bOk = succeeded(b)
    const directDiff =
      Number(a.executionHost === LOCAL_EXECUTION_HOST_ID) -
      Number(b.executionHost === LOCAL_EXECUTION_HOST_ID)
    const modeDiff = MODE_RANK[a.mode] - MODE_RANK[b.mode]
    const order = [
      Number(aOk) - Number(bOk),
      // Good answers rank freshness before directness; failed entries carry no live bots,
      // so direct pairing wins first while freshness still breaks ties between two relays.
      ...(aOk && bOk ? [modeDiff, directDiff] : [directDiff, modeDiff]),
      creates(a) - creates(b),
      a.readAt - b.readAt
    ]
    return (order.find((step) => step !== 0) ?? 0) > 0
  }
  // A kept or failed answer may name a process that has since restarted: it counts as unknown.
  const copyOf = (entry: HomeComputerEntry) =>
    entry.mode === 'live' && succeeded(entry) ? entry : { installationId: entry.installationId }
  return bestServerCopies(entries, copyOf, better)
}

type CopyGroups = { groups: readonly BotGroup[]; bots: readonly PhoneBot[]; readAt: number }

/** The newest rooms read for each copy of a store, through whichever computer read them. */
export function newestCopyGroups(
  entries: readonly HomeComputerEntry[],
  freshGroupsOf: ReadonlyMap<string, readonly BotGroup[]>
): (entry: HomeComputerEntry) => CopyGroups | undefined {
  const byInstall = new Map<string, (CopyGroups & { entry: HomeComputerEntry })[]>()
  for (const entry of entries) {
    const groups = entry.mode === 'live' ? freshGroupsOf.get(entry.key) : undefined
    if (entry.installationId && groups !== undefined) {
      const bots = entry.answer.kind === 'bots' ? entry.answer.bots : []
      const copies = byInstall.get(entry.installationId) ?? []
      copies.push({ entry, groups, bots, readAt: entry.readAt })
      byInstall.set(entry.installationId, copies)
    }
  }
  // A named process takes only its own copy's rooms; an unknown one is listed only as its store's one copy.
  const ofCopy = (copy: HomeComputerEntry, entry: HomeComputerEntry): boolean =>
    entry.runtimeId ? copy.runtimeId === entry.runtimeId : sameServerCopy(copy, entry)
  return (entry) => {
    let newest: CopyGroups | undefined
    for (const copy of byInstall.get(entry.installationId ?? '') ?? []) {
      if (ofCopy(copy.entry, entry) && (!newest || copy.readAt > newest.readAt)) {
        newest = copy
      }
    }
    return newest
  }
}
