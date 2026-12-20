import { readLocalWebUIState } from './web-ui-state'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import type { PairedUiState } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import { readJson, writeJson } from '../web-storage'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

const PENDING_SHOW_BOTH_QUOTAS_KEY = 'orca.web.pendingStatusBarShowBothQuotas.v1'
function headKey(environmentId?: string | null): string {
  return `orca.web.showBothQuotasHead.v2.${JSON.stringify(environmentId ?? null)}`
}

type ShowBothQuotasUpdate = { statusBarShowBothQuotas?: boolean }
type PendingShowBothQuotas = {
  statusBarShowBothQuotas: boolean
  writeId?: string
  environmentId?: string | null
}
function pendingKey(id: string | null): string {
  return id ? `${PENDING_SHOW_BOTH_QUOTAS_KEY}.${id}` : PENDING_SHOW_BOTH_QUOTAS_KEY
}

function wasAcknowledged(entry: PendingShowBothQuotas): boolean {
  const head = window.localStorage.getItem(headKey(entry.environmentId))
  return (!head || head === entry.writeId) && !window.localStorage.getItem(pendingKey(head))
}

export function getPendingShowBothQuotasWriteGeneration(environmentId?: string): string {
  return window.localStorage.getItem(headKey(environmentId)) ?? ''
}

/** Reads the durable pending entry, including the per-write identifier when one was stored. */
export function readPendingShowBothQuotasEntry(
  environmentId?: string,
  head = window.localStorage.getItem(headKey(environmentId))
): PendingShowBothQuotas | undefined {
  const pending = readJson<{
    statusBarShowBothQuotas?: boolean
    writeId?: unknown
    environmentId?: unknown
  }>(pendingKey(head), {})
  if (typeof pending.statusBarShowBothQuotas !== 'boolean') {
    return undefined
  }
  return {
    statusBarShowBothQuotas: pending.statusBarShowBothQuotas,
    writeId: typeof pending.writeId === 'string' && pending.writeId ? pending.writeId : undefined,
    environmentId:
      typeof pending.environmentId === 'string' || pending.environmentId === null
        ? pending.environmentId
        : undefined
  }
}

/** Durable unacknowledged Show-both-quotas write, so a supporting host's stale false cannot clobber a local opt-in an older host rejected. */
export function readPendingShowBothQuotas(environmentId: string | undefined): boolean | undefined {
  const entry = readPendingShowBothQuotasEntry(environmentId)
  return entry?.environmentId !== undefined && entry.environmentId === (environmentId ?? null)
    ? entry.statusBarShowBothQuotas
    : undefined
}

/** Queues the write before the host attempt; a failed attempt leaves it for replay. Returns its per-write identifier. */
export function queuePendingShowBothQuotas(
  updates: ShowBothQuotasUpdate,
  environmentId: string | undefined
): string | undefined {
  if (updates.statusBarShowBothQuotas === undefined) {
    return undefined
  }
  const writeId = createNonSecureContextUuid()
  const previous = window.localStorage.getItem(headKey(environmentId))
  // Publish only after the payload exists. Acknowledgments never mutate the shared pointer.
  writeJson(pendingKey(writeId), {
    statusBarShowBothQuotas: updates.statusBarShowBothQuotas === true,
    writeId,
    environmentId: environmentId ?? null
  })
  window.localStorage.setItem(headKey(environmentId), writeId)
  if (previous) {
    window.localStorage.removeItem(pendingKey(previous))
  }
  return writeId
}

/** Clears the pending write only when it is the acknowledged write itself, preserving a newer edit made mid-request. */
export function acknowledgePendingShowBothQuotas(
  updates: ShowBothQuotasUpdate,
  writeId?: string,
  environmentId?: string
): boolean {
  if (updates.statusBarShowBothQuotas === undefined) {
    return false
  }
  const head = window.localStorage.getItem(headKey(environmentId))
  const entry = readPendingShowBothQuotasEntry(environmentId, head)
  if (
    !entry ||
    entry.environmentId !== (environmentId ?? null) ||
    entry.statusBarShowBothQuotas !== (updates.statusBarShowBothQuotas === true) ||
    entry.writeId !== writeId
  ) {
    return false
  }
  window.localStorage.removeItem(pendingKey(head))
  return head === window.localStorage.getItem(headKey(environmentId))
}

/** Keeps an unacknowledged local write over a supporting host's explicit value until replayed. */
export function applyPendingShowBothQuotas(
  next: { statusBarShowBothQuotas?: boolean },
  incoming: { statusBarShowBothQuotas?: boolean },
  environmentId: string | undefined
): void {
  const pending = readPendingShowBothQuotas(environmentId)
  if (pending !== undefined && incoming.statusBarShowBothQuotas !== undefined) {
    next.statusBarShowBothQuotas = pending
  }
}

/** Replays a queued write once the host proves support by carrying the field, then reflects it into the incoming state. */
export async function replayPendingShowBothQuotas(
  ui: { statusBarShowBothQuotas?: boolean },
  environmentId: string | undefined
): Promise<void> {
  const entry = readPendingShowBothQuotasEntry(environmentId)
  if (
    !entry ||
    entry.environmentId === undefined ||
    entry.environmentId !== (environmentId ?? null) ||
    ui.statusBarShowBothQuotas === undefined
  ) {
    return
  }
  let acknowledged = false
  let hostWriteSucceeded = false
  try {
    await callRuntimeResult(
      'ui.set',
      { statusBarShowBothQuotas: entry.statusBarShowBothQuotas },
      15_000
    )
    hostWriteSucceeded = true
    acknowledged = acknowledgePendingShowBothQuotas(
      { statusBarShowBothQuotas: entry.statusBarShowBothQuotas },
      entry.writeId,
      environmentId
    )
  } catch {
    // Still unacknowledged; hydration keeps the local value over the host's.
  }
  const current = readPendingShowBothQuotasEntry(environmentId)
  const isOwnEntry =
    current !== undefined &&
    current.writeId === entry.writeId &&
    current.statusBarShowBothQuotas === entry.statusBarShowBothQuotas
  if (hostWriteSucceeded) {
    // Why: an overlapping replay may have removed the entry first; success is tracked separately, but a newer pending write still supersedes this replay.
    if (!current || isOwnEntry) {
      if (acknowledged || wasAcknowledged(entry)) {
        ui.statusBarShowBothQuotas = entry.statusBarShowBothQuotas
      }
    }
    return
  }
  if (isOwnEntry || (!current && wasAcknowledged(entry))) {
    ui.statusBarShowBothQuotas = entry.statusBarShowBothQuotas
  }
}

export async function replayQuotaDuringHydration(
  ui: PairedUiState,
  environmentId: string | undefined
): Promise<void> {
  if (
    ui.statusBarShowBothQuotas === undefined ||
    readPendingShowBothQuotas(environmentId) === undefined
  ) {
    return
  }
  const beforeReplay = readLocalWebUIState()
  await replayPendingShowBothQuotas(ui, environmentId)
  if (environmentId !== requireActiveEnvironmentOrNull()?.id) {
    throw new Error('Environment changed during UI hydration')
  }
  const latest = readLocalWebUIState()
  for (const key of Object.keys(ui) as (keyof PairedUiState)[]) {
    if (JSON.stringify(beforeReplay[key]) !== JSON.stringify(latest[key])) {
      delete ui[key]
    }
  }
}

export function freshQuotaSnapshot(
  hostUI: PairedUiState,
  generation: string,
  initial: boolean
): PairedUiState {
  const latest = readLocalWebUIState()
  const changed =
    generation !== getPendingShowBothQuotasWriteGeneration(requireActiveEnvironmentOrNull()?.id) ||
    (latest.statusBarShowBothQuotas === true) !== initial
  return changed ? { ...hostUI, statusBarShowBothQuotas: latest.statusBarShowBothQuotas } : hostUI
}
