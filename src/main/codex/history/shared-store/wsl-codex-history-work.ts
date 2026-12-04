import type { WslHistoryGuestSession } from './wsl-codex-history-guest'
import type { WslHistoryResult, WslHistoryStore } from './wsl-codex-history-protocol'
import { healWslCodexHistory } from './wsl-codex-history-heal'

const IMPORT_INTERVAL_MS = 10 * 60_000

export type WslCodexHistoryImportTarget = WslHistoryStore & { sourceHome: string }

export type DistroHistoryWork = {
  target: WslHistoryStore
  pending: Set<string>
  recover: boolean
  allowHeal: boolean
  requested?: WslCodexHistoryImportTarget
  importing?: { target: WslCodexHistoryImportTarget; controller: AbortController }
  imported?: { sourceHome: string; at: number }
  healing?: AbortController
}

export type LaunchSession = {
  controller: AbortController
  ready: Promise<WslHistoryGuestSession>
  session?: WslHistoryGuestSession
}

export type DistroLaunchWork = DistroHistoryWork & {
  liveSession: LaunchSession | null
  retiring?: Promise<void>
  sharingIntent?: { shared: boolean }
  passes: number
  launches: number
}

export function createDistroLaunchWork(
  target: WslHistoryStore,
  retiring: Promise<void> | undefined
): DistroLaunchWork {
  return {
    target,
    liveSession: null,
    retiring,
    passes: 0,
    launches: 0,
    pending: new Set(),
    recover: true,
    allowHeal: false
  }
}

export function deferHistoryWork(work: DistroHistoryWork): void {
  work.recover = true
  work.allowHeal = false
  work.pending.clear()
  delete work.requested
  work.importing?.controller.abort()
  work.healing?.abort()
}

export function recordPending(work: DistroHistoryWork, output: WslHistoryResult): void {
  work.recover = output.pendingIncomplete === true
  for (const name of output.pending ?? []) {
    work.pending.add(name)
  }
}

export function requestHistoryImport(
  work: DistroHistoryWork,
  target: WslCodexHistoryImportTarget
): void {
  if (work.importing && !work.importing.controller.signal.aborted) {
    if (work.importing.target.sourceHome === target.sourceHome) {
      return
    }
    work.importing.controller.abort()
  }
  if (
    work.imported?.sourceHome !== target.sourceHome ||
    Date.now() - work.imported.at >= IMPORT_INTERVAL_MS
  ) {
    work.requested = target
  }
}

export function startHistoryImport(
  work: DistroHistoryWork,
  session: WslHistoryGuestSession,
  target: WslCodexHistoryImportTarget,
  onSettled: () => void
): void {
  delete work.requested
  work.allowHeal = false
  const controller = new AbortController()
  work.importing = { target, controller }
  void session
    .request(
      { op: 'import', sourceHome: target.sourceHome, storeHome: target.storeHome },
      { signal: controller.signal }
    )
    .result.then((output) => {
      if (!controller.signal.aborted) {
        recordPending(work, output)
        work.allowHeal = true
        if (output.result === 'imported') {
          work.imported = { sourceHome: target.sourceHome, at: Date.now() }
        }
      } else {
        work.recover = true
      }
    })
    .catch((error: unknown) => {
      work.recover = true
      if (!controller.signal.aborted) {
        work.allowHeal = true
        console.warn('[codex-account-history] Importing WSL Codex history failed:', error)
      }
    })
    .finally(() => {
      delete work.importing
      onSettled()
    })
}

export function startHistoryHeal(
  work: DistroHistoryWork,
  session: WslHistoryGuestSession,
  onSettled: () => void
): void {
  work.allowHeal = false
  const controller = new AbortController()
  work.healing = controller
  void heal(work, session, controller.signal)
    .catch((error: unknown) => {
      work.recover = true
      if (!controller.signal.aborted) {
        console.warn('[codex-account-history] Indexing WSL shared history failed:', error)
      }
    })
    .finally(() => {
      delete work.healing
      onSettled()
    })
}

async function heal(
  work: DistroHistoryWork,
  session: WslHistoryGuestSession,
  signal: AbortSignal
): Promise<void> {
  if (work.recover && work.pending.size === 0) {
    const found = await session.request(
      { op: 'has-markers', storeHome: work.target.storeHome },
      { signal }
    ).result
    signal.throwIfAborted()
    work.pending = new Set(found.pending ?? [])
    work.recover = found.pendingIncomplete === true
  }
  if (work.pending.size > 0) {
    const healed = await healWslCodexHistory(
      work.target.distro,
      work.target.storeHome,
      [...work.pending],
      session,
      signal
    )
    work.recover ||= !healed
    work.pending.clear()
  }
}
