import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher
} from '#shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import type {
  CachedSessionResult,
  SessionResultUpdate,
  TitleSlot
} from './ai-vault-session-title-replay'
import type {
  AiVaultTitlePosition,
  AiVaultListResult,
  AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type TitleOrder = {
  request: number
  projection?: AiVaultTitlePosition
  /** Other lists' newer confirmations of this list's own live titles. */
  confirmed?: WeakSet<AiVaultSession>
}

// Even a project scan can hit its file cap before the parser drops
// internal tasks. A short ordinary page may end a borrowed observation,
// but it cannot disprove another list's own row.
export type TitleScan = {
  order: TitleOrder
  partial?: boolean
  completeThrough?: TitleOrder
  refresh?: { through: TitleOrder; whole: boolean; limit: CachedSessionResult['limit'] }
}

// Shared by all rows of the same host leg. Never replace the client's deletion fence.
const orders = new WeakMap<AiVaultListResult, Map<ExecutionHostId, TitleOrder>>()
export function titleOrder(
  result: AiVaultListResult,
  host: ExecutionHostId
): TitleOrder | undefined {
  const request = result.remoteScanIds?.[host]
  if (request === undefined) {
    return undefined
  }
  let hosts = orders.get(result)
  if (!hosts) {
    hosts = new Map()
    orders.set(result, hosts)
  }
  let order = hosts.get(host)
  if (!order) {
    order = { request, projection: result.remoteChatProjections?.[host] }
    hosts.set(host, order)
  }
  return order
}

// A slow file scan may project after a later request, or an old projection can arrive late.
// Two legacy replies use receipt order. Across restarts or upgrades only request order is shared.
export function compareTitleOrder(a: TitleOrder, b: TitleOrder): number {
  const left = a.projection
  const right = b.projection
  return left && right && left.instance === right.instance
    ? left.sequence - right.sequence
    : a.request - b.request
}

// A partial scan may have seen only a CLI row. A chat keeps its own observation across scopes.
const observed = new WeakMap<AiVaultSession, TitleOrder>()
export function titleObservation(session: AiVaultSession): TitleOrder | undefined {
  return observed.get(session)
}

export function recordTitles(result: AiVaultListResult): void {
  if (!result.remoteScanIds) {
    return
  }
  for (const session of result.sessions) {
    if (!session.structuredSession) {
      continue
    }
    const order = titleOrder(result, session.executionHostId)
    const prior = observed.get(session)
    if (order && (!prior || compareTitleOrder(order, prior) > 0)) {
      observed.set(session, order)
    }
  }
}

export function sameTitleOrder(order: TitleOrder, prior?: TitleOrder): boolean {
  return !!prior && compareTitleOrder(order, prior) === 0
}

type TitleRead = Pick<SessionResultUpdate, 'result' | 'limit' | 'scopeOnly' | 'scopePaths'>

// All and Project can share a single file scan. A new ownership
// projection can confirm a rename but cannot see a file that the
// shared scan skipped. The merged list's timestamp may be local.
function sharesFileScan(
  { result, scopePaths }: TitleRead,
  host: ExecutionHostId,
  files: TitleOrder['projection'],
  previous: CachedSessionResult | undefined,
  lists: ReadonlyMap<string, CachedSessionResult>
): boolean {
  if (files?.scannedAt) {
    const reused = (list: CachedSessionResult) => {
      const other = list.scans?.[host]?.order.projection
      return other?.instance === files.instance && other.scannedAt === files.scannedAt
    }
    if ((previous && reused(previous)) || Array.from(lists.values()).some(reused)) {
      return true
    }
  }
  // A global page and a project reusing it can both report a hidden row
  // from another project. That count says nothing about this chat. Rows
  // outside the scope identify such a scan even if its first reply was lost.
  if (!scopePaths.length) {
    return false
  }
  const match = createAiVaultScopeCwdMatcher(scopePaths)
  return result.sessions.some(
    (row) => row.executionHostId === host && !aiVaultSessionInScope(match, row)
  )
}

function mayCutOffTitle(
  previous: CachedSessionResult,
  host: ExecutionHostId,
  limit: number
): boolean {
  // A repeat of the short scan must not discard an earlier off-page hit either.
  if (previous.observedTitles?.some((row) => row.executionHostId === host)) {
    return true
  }
  // The scanner limits files before it applies chat ownership. Even a
  // non-chat file can displace a chat within the visible result limit.
  let count = 0
  let live = false
  for (const row of previous.titleSessions ?? previous.result.sessions) {
    if (row.executionHostId === host) {
      count++
      // An ordinary rename retires the searchable text, not the file's rank.
      live ||= 'id' in row ? !!row.structuredSession : !!row.listed
      if (live && count >= limit) {
        return true
      }
    }
  }
  return false
}

// Discarded files can exhaust a smaller scan before it reaches a live
// chat. A short page alone is not evidence that a borrowed title is gone.
function reconcilesTitles(
  entry: TitleRead,
  host: ExecutionHostId,
  previous: CachedSessionResult | undefined,
  force: boolean,
  lists: ReadonlyMap<string, CachedSessionResult>
): boolean {
  if (force) {
    return true
  }
  const { result, limit } = entry
  const scan = titleOrder(result, host)
  if (!scan) {
    return false
  }
  const prior = previous?.scans?.[host]
  const depth = prior?.refresh?.limit
  if (
    limit !== 'unlimited' &&
    (previous || result.hiddenRowCount) &&
    sharesFileScan(entry, host, scan.projection, previous, lists)
  ) {
    return false
  }
  const hidden = result.hiddenRowCount ?? 0
  if (hidden) {
    if (limit === 'unlimited') {
      return true
    }
    // A hidden row may belong to a different project even if every visible
    // row is in scope. Hiding a chat alone would not shrink the file page.
    if (
      previous?.limit === limit &&
      depth === limit &&
      previous.result.sessions.length > result.sessions.length + hidden
    ) {
      return false
    }
    // A deeper scan can settle a title retained below a shorter page's
    // cutoff, including when the shallower view was in a sibling list.
    const expands = (list: CachedSessionResult) =>
      list.limit !== 'unlimited' &&
      list.limit < limit &&
      !list.stale &&
      !list.rescannedHosts?.has(host) &&
      list.observedTitles?.some((row) => row.executionHostId === host)
    if ((previous && expands(previous)) || Array.from(lists.values()).some(expands)) {
      return true
    }
  }
  const bounded = previous && !hidden && limit !== 'unlimited'
  if (
    bounded &&
    depth !== undefined &&
    (depth === 'unlimited' || depth > limit) &&
    mayCutOffTitle(previous, host, limit)
  ) {
    return false
  }
  return (
    prior?.refresh?.whole === false &&
    !previous?.stale &&
    !previous?.rescannedHosts?.has(host) &&
    compareTitleOrder(scan, prior.order) > 0
  )
}

// Share the depth check across all retained slots for the same host.
export function titleReconciler(
  entry: TitleRead,
  previous: CachedSessionResult | undefined,
  force: boolean,
  lists: ReadonlyMap<string, CachedSessionResult>
): (host: ExecutionHostId) => boolean {
  const hosts = new Map<ExecutionHostId, boolean>()
  return (host) => {
    let covered = hosts.get(host)
    if (covered === undefined) {
      covered = reconcilesTitles(entry, host, previous, force, lists)
      hosts.set(host, covered)
    }
    return covered
  }
}

export function nextTitleScan(
  order: TitleOrder,
  host: ExecutionHostId,
  previous: CachedSessionResult | undefined,
  {
    partial,
    complete,
    force,
    entry
  }: { partial: boolean; complete: boolean; force: boolean; entry: CachedSessionResult }
): TitleScan {
  const prior =
    previous && !previous.stale && !previous.rescannedHosts?.has(host)
      ? previous.scans?.[host]
      : undefined
  const covered = entry.refresh && complete && !partial
  return {
    order,
    partial,
    completeThrough: covered ? order : prior?.completeThrough,
    refresh:
      covered && (force || entry.limit === 'unlimited')
        ? { through: order, whole: !entry.refresh?.length, limit: entry.limit }
        : prior?.refresh
  }
}

export function borrowedTitle(entry: CachedSessionResult, session: AiVaultSession): boolean {
  const own = titleOrder(entry.result, session.executionHostId)
  const seen = titleObservation(session)
  return !!own && !!seen && !sameTitleOrder(own, seen) && !own.confirmed?.has(session)
}

export function titleCoverage(
  scan: TitleScan | undefined,
  inside: boolean,
  borrowed: boolean
): TitleOrder | undefined {
  if (inside && borrowed) {
    return scan?.completeThrough
  }
  return inside || scan?.refresh?.whole ? scan?.refresh?.through : undefined
}

export function hasNewerScan(
  entry: CachedSessionResult,
  result: AiVaultListResult,
  host: ExecutionHostId
): boolean {
  const scan = titleOrder(result, host)
  const cached = entry.scans?.[host]
  return (
    scan !== undefined &&
    !!cached &&
    compareTitleOrder(cached.order, scan) > 0 &&
    !entry.stale &&
    !entry.rescannedHosts?.has(host)
  )
}

export function protectsTitle(
  entry: CachedSessionResult,
  result: AiVaultListResult,
  host: ExecutionHostId,
  slot?: TitleSlot
): boolean {
  const scan = titleOrder(result, host)
  if (!scan) {
    return false
  }
  const observed = slot && 'id' in slot ? titleObservation(slot) : undefined
  if (!hasNewerScan(entry, result, host)) {
    // A borrowed row can be newer than the list slot it occupies.
    return !!observed && compareTitleOrder(observed, scan) > 0
  }
  const newer = entry.scans?.[host]
  return (
    !newer?.partial ||
    (!!newer.completeThrough && compareTitleOrder(newer.completeThrough, scan) >= 0) ||
    (!!observed && compareTitleOrder(observed, scan) >= 0)
  )
}
