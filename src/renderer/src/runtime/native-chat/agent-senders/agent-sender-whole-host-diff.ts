import type {
  AgentSenderAssociation,
  AgentSenderPublication
} from '../../../../../shared/orchestration/mailbox/agent-sender-associations'
import {
  HostPartDraft,
  wholeHostRowsFor,
  type HostPart,
  type LocatedRows as BaseLocatedRows
} from './agent-sender-host-part'
import type { LocatedAgentSender } from './agent-sender-index'

export type PaneAliases = {
  windowPane: (host: string, hostPane: string) => string | null | undefined
}

type LocatedRows = BaseLocatedRows & {
  paneAliases: PaneAliases
  host: string
}

type BuiltPart = {
  paneAliases: PaneAliases
  host: string
  scopes: Record<string, AgentSenderPublication>
  part: HostPart
}

const key = (host: string, address: string) => JSON.stringify([host, address])
const locatedRows = new WeakMap<AgentSenderPublication, LocatedRows>()
const placedRowsCache = new WeakMap<
  PaneAliases,
  Map<string, WeakMap<AgentSenderAssociation, LocatedAgentSender | null>>
>()
const hostParts = new WeakMap<object, BuiltPart>()
/** Each host's newest part: the base a later scope or whole-host change edits instead of rebuilding. */
const latestParts = new Map<string, BuiltPart>()

type LocateCtx = {
  host: string
  paneAliases: PaneAliases
  byRow: WeakMap<AgentSenderAssociation, LocatedAgentSender | null>
  onJoin: () => void
}

function placedRowMap(paneAliases: PaneAliases, host: string) {
  let byHost = placedRowsCache.get(paneAliases)
  if (!byHost) {
    byHost = new Map()
    placedRowsCache.set(paneAliases, byHost)
  }
  let byRow = byHost.get(host)
  if (!byRow) {
    byRow = new WeakMap()
    byHost.set(host, byRow)
  }
  return byRow
}

function placeRow(row: AgentSenderAssociation, ctx: LocateCtx): LocatedAgentSender | null {
  const cached = ctx.byRow.get(row)
  if (cached !== undefined) {
    return cached
  }
  ctx.onJoin()
  const actual = ctx.paneAliases.windowPane(ctx.host, row.paneKey)
  const located: LocatedAgentSender | null =
    actual === null
      ? null
      : { ...row, host: ctx.host, paneKey: actual ?? row.paneKey, hostPaneKey: row.paneKey }
  ctx.byRow.set(row, located)
  return located
}

function locateSubset(
  rawAssocs: readonly AgentSenderAssociation[],
  rawAttaches: readonly (AgentSenderAssociation & { homePeerFingerprint: string })[],
  peer: string | undefined,
  ctx: LocateCtx
): BaseLocatedRows {
  const associations: LocatedAgentSender[] = []
  for (const row of rawAssocs) {
    const located = placeRow(row, ctx)
    if (located !== null) {
      associations.push(located)
    }
  }
  const attachments: (readonly [string, LocatedAgentSender])[] = []
  if (peer) {
    for (const row of rawAttaches) {
      const located = placeRow(row, ctx)
      if (located !== null) {
        attachments.push([key(peer, row.homePeerFingerprint), located] as const)
      }
    }
  }
  return { associations, attachments }
}

function locate(publication: AgentSenderPublication, ctx: LocateCtx): LocatedRows {
  const cached = locatedRows.get(publication)
  if (cached?.paneAliases === ctx.paneAliases && cached.host === ctx.host) {
    return cached
  }
  const subset = locateSubset(
    publication.associations,
    publication.attachments,
    publication.peerFingerprint,
    ctx
  )
  const rows: LocatedRows = { paneAliases: ctx.paneAliases, host: ctx.host, ...subset }
  locatedRows.set(publication, rows)
  return rows
}

function diffByRef<T>(previous: readonly T[], next: readonly T[]): { removed: T[]; added: T[] } {
  const remaining = new Map<T, number>()
  for (const row of previous) {
    remaining.set(row, (remaining.get(row) ?? 0) + 1)
  }
  const added: T[] = []
  for (const row of next) {
    const count = remaining.get(row)
    if (count && count > 0) {
      if (count === 1) {
        remaining.delete(row)
      } else {
        remaining.set(row, count - 1)
      }
    } else {
      added.push(row)
    }
  }
  const removed: T[] = []
  for (const [row, count] of remaining) {
    for (let i = 0; i < count; i++) {
      removed.push(row)
    }
  }
  return { removed, added }
}

function builtHostPart(scopes: Record<string, AgentSenderPublication>, ctx: LocateCtx): HostPart {
  const draft = new HostPartDraft(undefined, ctx.onJoin)
  const whole = scopes['*']
  if (whole) {
    draft.rows(locate(whole, ctx), 1, (row) => !Object.hasOwn(scopes, row.worktreeId))
    draft.publicationPrincipals(whole, 1)
  }
  for (const [id, publication] of Object.entries(scopes)) {
    if (id !== '*') {
      draft.rows(locate(publication, ctx), 1)
      draft.publicationPrincipals(publication, 1)
    }
  }
  return draft.finish()
}

function editedHostPart(
  previous: BuiltPart,
  scopes: Record<string, AgentSenderPublication>,
  ctx: LocateCtx
): HostPart {
  const draft = new HostPartDraft(previous.part, ctx.onJoin)
  const whole = scopes['*']
  const wholeRows = whole && locate(whole, ctx)
  const ids = new Set([...Object.keys(previous.scopes), ...Object.keys(scopes)])
  ids.delete('*')
  for (const id of ids) {
    const before = previous.scopes[id]
    const after = scopes[id]
    if (before === after) {
      continue
    }
    if (before) {
      draft.rows(locate(before, ctx), -1)
      draft.publicationPrincipals(before, -1)
    } else if (wholeRows) {
      draft.rows(wholeHostRowsFor(wholeRows, id), -1)
    }
    if (after) {
      draft.rows(locate(after, ctx), 1)
      draft.publicationPrincipals(after, 1)
    } else if (wholeRows) {
      draft.rows(wholeHostRowsFor(wholeRows, id), 1)
    }
  }
  return draft.finish()
}

function tryEditedWholeHostPart(
  previous: BuiltPart,
  scopes: Record<string, AgentSenderPublication>,
  ctx: LocateCtx
): HostPart | null {
  const prevWhole = previous.scopes['*']
  const nextWhole = scopes['*']
  if (!prevWhole || !nextWhole || prevWhole.peerFingerprint !== nextWhole.peerFingerprint) {
    return null
  }
  const assocDiff = diffByRef(prevWhole.associations, nextWhole.associations)
  const totalChurn = assocDiff.removed.length + assocDiff.added.length
  if (prevWhole.associations.length === 0 || totalChurn * 2 >= prevWhole.associations.length) {
    return null
  }
  const attachDiff = diffByRef(prevWhole.attachments, nextWhole.attachments)
  const peer = nextWhole.peerFingerprint
  const draft = new HostPartDraft(previous.part, ctx.onJoin)
  const unshadowedInBoth = (row: LocatedAgentSender) =>
    !Object.hasOwn(previous.scopes, row.worktreeId) && !Object.hasOwn(scopes, row.worktreeId)
  if (assocDiff.removed.length > 0 || attachDiff.removed.length > 0) {
    draft.rows(locateSubset(assocDiff.removed, attachDiff.removed, peer, ctx), -1, unshadowedInBoth)
  }
  if (assocDiff.added.length > 0 || attachDiff.added.length > 0) {
    draft.rows(locateSubset(assocDiff.added, attachDiff.added, peer, ctx), 1, unshadowedInBoth)
  }
  draft.publicationPrincipals(prevWhole, -1)
  draft.publicationPrincipals(nextWhole, 1)

  const ids = new Set([...Object.keys(previous.scopes), ...Object.keys(scopes)])
  ids.delete('*')
  let prevWholeRows: LocatedRows | undefined
  let nextWholeRows: LocatedRows | undefined
  for (const id of ids) {
    const before = previous.scopes[id]
    const after = scopes[id]
    if (before && after) {
      if (before !== after) {
        draft.rows(locate(before, ctx), -1)
        draft.publicationPrincipals(before, -1)
        draft.rows(locate(after, ctx), 1)
        draft.publicationPrincipals(after, 1)
      }
    } else if (before && !after) {
      draft.rows(locate(before, ctx), -1)
      draft.publicationPrincipals(before, -1)
      nextWholeRows ??= locate(nextWhole, ctx)
      draft.rows(wholeHostRowsFor(nextWholeRows, id), 1)
    } else if (!before && after) {
      prevWholeRows ??= locate(prevWhole, ctx)
      draft.rows(wholeHostRowsFor(prevWholeRows, id), -1)
      draft.rows(locate(after, ctx), 1)
      draft.publicationPrincipals(after, 1)
    }
  }
  return draft.finish()
}

/** The whole-host publication is the baseline; each newer scope replaces its worktree's rows. */
export function resolveHostPart(
  host: string,
  scopes: Record<string, AgentSenderPublication>,
  paneAliases: PaneAliases,
  onJoin: () => void
): HostPart {
  const cached = hostParts.get(scopes)
  if (cached?.paneAliases === paneAliases && cached.host === host) {
    return cached.part
  }
  const ctx: LocateCtx = { host, paneAliases, byRow: placedRowMap(paneAliases, host), onJoin }
  const previous = latestParts.get(host)
  const whole = scopes['*']
  let part: HostPart
  if (previous?.paneAliases === paneAliases && previous.scopes['*'] === whole) {
    part = editedHostPart(previous, scopes, ctx)
  } else if (
    previous?.paneAliases === paneAliases &&
    previous.scopes['*'] !== undefined &&
    whole !== undefined
  ) {
    part = tryEditedWholeHostPart(previous, scopes, ctx) ?? builtHostPart(scopes, ctx)
  } else {
    part = builtHostPart(scopes, ctx)
  }
  const built = { paneAliases, host, scopes, part }
  hostParts.set(scopes, built)
  latestParts.set(host, built)
  return part
}

export function pruneLatestHostParts(activeHosts: ReadonlyMap<string, HostPart>): void {
  for (const host of latestParts.keys()) {
    if (!activeHosts.has(host)) {
      latestParts.delete(host)
    }
  }
}
