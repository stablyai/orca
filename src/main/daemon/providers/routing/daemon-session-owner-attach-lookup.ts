import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { TerminalSessionOwnerUnverifiedError } from '../../protocol/daemon-errors'
import { monotonicNow } from '../../../../shared/concurrency/deadline-settle-notifier'
import { sharedPromiseSettlementWaiters } from '../../../../shared/concurrency/promise-settlement-waiters'
import { assertClientConnected } from './daemon-session-owner-attach'
import type { OwnerInventory } from './daemon-session-owner-inventory'
import type { DaemonSessionOwnerResolution } from './daemon-session-owner-resolution'

type DaemonAttachOwnerLookupOptions = Pick<
  PtySpawnOptions,
  'expectedIncarnationId' | 'expectedIncarnationIsAuthoritative' | 'signal'
> & { sessionId: string }

export type DaemonAttachOwnerLookupPort<T extends IPtyProvider> = {
  timeoutMs: number
  inventory: () => Promise<OwnerInventory<T>>
  currentEpoch: () => number
  resolveInventory: (
    inventory: OwnerInventory<T>,
    sessionId: string,
    expectedIncarnationId: string | undefined,
    expectedIncarnationIsAuthoritative: boolean
  ) => DaemonSessionOwnerResolution<T>
}

// An attach rereads once after a superseded inventory, within one caller-owned deadline.
export async function resolveDaemonSessionOwnerForAttach<T extends IPtyProvider>(
  {
    sessionId,
    expectedIncarnationId,
    expectedIncarnationIsAuthoritative = false,
    signal
  }: DaemonAttachOwnerLookupOptions,
  port: DaemonAttachOwnerLookupPort<T>
): Promise<DaemonSessionOwnerResolution<T>> {
  const deadline = monotonicNow() + port.timeoutMs
  const timeout = () => new TerminalSessionOwnerUnverifiedError(sessionId)
  const remainingTime = (): number => {
    assertClientConnected(signal)
    const remaining = deadline - monotonicNow()
    if (remaining <= 0) {
      throw timeout()
    }
    return remaining
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const timeoutMs = remainingTime()
    // This waiter's deadline and signal belong only to the caller.
    const inventory = await sharedPromiseSettlementWaiters(port.inventory())
      .wait({ signal, timeoutMs, createTimeoutError: timeout })
      .catch((error: unknown) => {
        remainingTime()
        throw error
      })
    remainingTime()
    if (inventory.epoch === port.currentEpoch()) {
      return port.resolveInventory(
        inventory,
        sessionId,
        expectedIncarnationId,
        expectedIncarnationIsAuthoritative
      )
    }
  }
  return { kind: 'unknown' }
}
