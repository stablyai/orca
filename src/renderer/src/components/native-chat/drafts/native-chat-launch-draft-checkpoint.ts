import { pendingCreationId, type LaunchMoveTarget } from './native-chat-draft-scope'
import * as memory from './native-chat-composer-draft-memory'

// The receipt must survive a clear or replacement until storage confirms it.
export const pendingLaunchReceipts = new Map<string, string>()
export function replayLaunchReceipt(scope: string, id: unknown): void {
  if (typeof id === 'string' && id.startsWith('launch-move-') && id.endsWith(`:${scope}`)) {
    pendingLaunchReceipts.set(scope, id)
  }
}

const local = new Map<string, () => void>()
const retiring = new Set<string>()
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
  apply: () => Promise<void>,
  busy: () => void
): Promise<void> {
  if (local.has(scope)) {
    return
  }
  const manager = locks()
  if (!manager) {
    return apply()
  }
  await manager.request(`orca:${scope}`, { ifAvailable: true }, (lock) =>
    lock && !local.has(scope) ? apply() : busy()
  )
}

export function resetLaunchDraftRecoveryForTests(): void {
  local.forEach((release) => release())
  local.clear()
  retiring.clear()
  launchTargets.clear()
  recoveringChats.clear()
  pendingLaunchReceipts.clear()
}
