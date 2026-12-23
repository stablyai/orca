import { pendingCreationId, type LaunchMoveTarget } from './native-chat-draft-scope'
import * as memory from './native-chat-composer-draft-memory'

const local = new Map<string, () => void>()
const retiring = new Set<string>()
export const launchTargets = new Map<string, LaunchMoveTarget>()
export const recoveringChats = new Map<string, (changes: typeof memory.unconfirmed) => void>()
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
  apply: () => Promise<void>
): Promise<void> {
  if (local.has(scope)) {
    return
  }
  const manager = locks()
  if (!manager) {
    return apply()
  }
  await manager.request(`orca:${scope}`, { ifAvailable: true }, (lock) =>
    lock && !local.has(scope) ? apply() : undefined
  )
}

export function resetLaunchDraftRecoveryForTests(): void {
  local.forEach((release) => release())
  local.clear()
  retiring.clear()
  launchTargets.clear()
  recoveringChats.clear()
}
