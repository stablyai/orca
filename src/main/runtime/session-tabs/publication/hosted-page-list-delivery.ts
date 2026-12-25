import type { ClientHostedPageReconciliationWindow } from '../../browser/client-pages/client-hosted-page-reconciliation-window'
import type { MobileSessionTabSubscription } from '../../construction/mobile-session-tab-subscription'
import type { SessionTabListName } from '../../client/navigation/client-session-tab-selection'
import type { createMobileSessionTabsDelivery } from './mobile-session-tabs-delivery'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'

export type HostedPageListDeliveryHost = {
  readonly reconciliation: Pick<ClientHostedPageReconciliationWindow, 'markReconciled'>
  selectListeners(
    worktree?: string,
    deviceId?: string,
    candidates?: Iterable<MobileSessionTabSubscription>,
    list?: SessionTabListName
  ): MobileSessionTabSubscription[]
  listOf(deviceId: string, worktree: string): SessionTabListName
  createDelivery(list: SessionTabListName): ReturnType<typeof createMobileSessionTabsDelivery>
  readTabs(
    worktree: string,
    deviceId: string,
    options: { includeAgentSenders: boolean }
  ): Promise<RuntimeMobileSessionTabsResult>
  nextSequence(): number
}

/** Delivers the tab lists that waited for a device to say which of its hosted pages it still has. */
export class HostedPageListDelivery {
  constructor(private readonly host: HostedPageListDeliveryHost) {}

  /** Reconcile client-hosted pages per paired device; one attached client cannot account for another's pages. */
  async pagesReconciled(pairedDeviceId: string): Promise<void> {
    const held = this.host.reconciliation.markReconciled(pairedDeviceId)
    if (!held?.size) {
      return
    }
    const candidates = this.host.selectListeners(undefined, pairedDeviceId)
    if (candidates.length === 0) {
      return
    }
    const delivered: Promise<boolean>[] = []
    for (const worktree of held) {
      // The device's own list there: a teammate's own in their agent's Home holds their pages.
      const list = this.host.listOf(pairedDeviceId, worktree)
      const selected = this.host.selectListeners(worktree, pairedDeviceId, candidates, list)
      if (selected.length === 0) {
        continue
      }
      delivered.push(
        this.host.createDelivery(list)(
          await this.host.readTabs(worktree, pairedDeviceId, {
            includeAgentSenders: false
          }),
          this.host.nextSequence(),
          pairedDeviceId,
          selected,
          'reconciliation'
        )
      )
    }
    await Promise.all(delivered)
  }
}
