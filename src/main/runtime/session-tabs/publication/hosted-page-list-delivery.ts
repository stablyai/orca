import type { ClientHostedPageReconciliationWindow } from '../../browser/client-pages/client-hosted-page-reconciliation-window'
import type { ClientHostedPageObservation } from '../../browser/client-pages/client-hosted-page-reconciliation-window'
import type { SessionTabListName } from '../../client/navigation/client-session-tab-selection'
import type { MobileSessionTabListeners } from './mobile-session-tab-listeners'
import type { SessionTabsPublication } from './session-tabs-publication'
import { tabListOfPty } from '../person/person-workspace-target'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'

export type HostedPageListDeliveryHost = {
  readonly reconciliation: Pick<ClientHostedPageReconciliationWindow, 'markReconciled' | 'observe'>
  readonly listeners: MobileSessionTabListeners
  readonly publication: SessionTabsPublication
  listOf(deviceId: string | undefined, worktree: string): SessionTabListName
  readTabs(
    worktree: string,
    deviceId: string,
    options: { includeAgentSenders: boolean }
  ): Promise<RuntimeMobileSessionTabsResult>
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
    const candidates = this.host.listeners.select(undefined, pairedDeviceId)
    if (candidates.length === 0) {
      return
    }
    const delivered: Promise<boolean>[] = []
    for (const worktree of held) {
      // The device's own list there: a teammate's own in their agent's Home holds their pages.
      const list = this.host.listOf(pairedDeviceId, worktree)
      const selected = this.host.listeners.select(worktree, pairedDeviceId, candidates, list)
      if (selected.length === 0) {
        continue
      }
      delivered.push(
        this.host.publication.createDelivery(list)(
          await this.host.readTabs(worktree, pairedDeviceId, {
            includeAgentSenders: false
          }),
          this.host.publication.nextSequence(),
          pairedDeviceId,
          selected,
          'reconciliation'
        )
      )
    }
    await Promise.all(delivered)
  }

  observe(
    frames: readonly RuntimeMobileSessionTabsResult[],
    clientNavigationId?: string,
    observer?: ClientHostedPageObservation
  ): void {
    // A device read its own workspace as the Home; its pages are observed where the host keeps them.
    const kept = frames.map((frame) => {
      const list = this.host.listOf(clientNavigationId, frame.worktree)
      return list === 'host'
        ? frame
        : { ...frame, worktree: tabListOfPty({ worktreeId: frame.worktree, holder: list }) }
    })
    this.host.reconciliation.observe(kept, clientNavigationId, observer)
  }
}
