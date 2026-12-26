import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { pendingCreationId, type LaunchMoveTarget } from './native-chat-draft-scope'
import * as memory from './native-chat-composer-draft-memory'

// The receipt must survive a clear or replacement until storage confirms it.
export const pendingLaunchReceipts = new Map<string, string>()
export function replayLaunchReceipt(scope: string, id: unknown): void {
  if (typeof id === 'string' && id.startsWith('launch-move-') && id.endsWith(`:${scope}`)) {
    pendingLaunchReceipts.set(scope, id)
  }
}

const journaled = new Map<string, number | null>()
export function journalRefusal(
  scope: string,
  change: memory.UnconfirmedDraftChange,
  journal: (changes: typeof memory.unconfirmed) => boolean
): void {
  const edit = change.draft?.savedAt ?? null
  if (
    !change.draft?.launchReceipt &&
    pendingLaunchReceipts.has(scope) &&
    journaled.get(scope) !== edit &&
    journal(new Map([[scope, change]]))
  ) {
    journaled.set(scope, edit)
  }
}

const local = new Map<string, () => void>()
const retiring = new Set<string>()
export const waiting = new Set<LaunchMoveTarget>()
export const waitingForSave = new Map<string, () => void>()
export const waitingForLock = new Set<string>()
export const launchTargets = new Map<string, LaunchMoveTarget>()
type Recovery = { owner: LaunchMoveTarget['owner']; save(changes: typeof memory.unconfirmed): void }
// Null holds the write barrier until a deleted workspace's in-flight recovery settles.
export const recoveringChats = new Map<string, Recovery | null>()
const locks = () => (typeof navigator === 'undefined' ? undefined : navigator.locks)

// A live creation owns the lock even while its input is empty. Chromium releases it on death.
export function holdPendingCreationDraft(scope: string): void {
  if (!pendingCreationId(scope)) {
    return
  }
  retiring.delete(scope)
  if (!local.has(scope)) {
    const held = Promise.withResolvers<void>()
    local.set(scope, held.resolve)
    void locks()
      ?.request(`orca:${scope}`, () => held.promise)
      .catch(() => {})
  }
}

export function retirePendingCreationDraft(scope: string, pending: boolean): void {
  if (local.has(scope)) {
    retiring.add(scope)
    if (!pending) {
      confirmLaunchDraftWrite(scope, null)
    }
  }
}

export function confirmLaunchDraftWrite(scope: string, receipt: string | null | undefined): void {
  waitingForSave.get(scope)?.()
  waitingForSave.delete(scope)
  journaled.delete(scope)
  pendingLaunchReceipts.delete(scope)
  const current = memory.records.get(scope)
  if (receipt && current?.launchReceipt === receipt) {
    const { launchReceipt: _, ...confirmed } = current
    memory.installNativeChatDraftRecord(scope, confirmed)
  }
  if (!current && receipt === null && retiring.delete(scope)) {
    local.get(scope)?.()
    local.delete(scope)
    launchTargets.delete(scope)
  }
}

export async function withIdleLaunchDraft(
  scope: string,
  target: LaunchMoveTarget,
  apply: () => Promise<void>,
  released: () => void
): Promise<void> {
  if (local.has(scope) || waitingForLock.has(scope)) {
    return
  }
  const manager = locks()
  if (!manager && isWebClientLocation()) {
    return
  }
  const refused = [scope, target.destinationScope].find((key) => memory.refusedScopes.has(key))
  if (refused) {
    waitingForSave.set(refused, released)
    return
  }
  if (!manager) {
    return apply()
  }
  const name = `orca:${scope}`
  await manager.request(name, { ifAvailable: true }, (lock) => {
    if (lock) {
      return local.has(scope) ? undefined : apply()
    }
    if (!waitingForLock.has(scope)) {
      waitingForLock.add(scope)
      const done = () => waitingForLock.delete(scope)
      void manager.request(name, released).then(done, done)
    }
    return undefined
  })
}

export function resetLaunchDraftRecoveryForTests(): void {
  local.forEach((release) => release())
  local.clear()
  retiring.clear()
  waiting.clear()
  waitingForSave.clear()
  waitingForLock.clear()
  launchTargets.clear()
  recoveringChats.clear()
  journaled.clear()
  pendingLaunchReceipts.clear()
}
