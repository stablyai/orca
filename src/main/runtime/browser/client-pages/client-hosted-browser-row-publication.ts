import type {
  ClientHostedBrowserRow,
  ClientHostedBrowserRowsEvent
} from '../../../../shared/browser/client-hosting/client-hosted-browser-rows'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import { projectClientHostedBrowserRows } from './client-hosted-browser-row-projection'
import type { RuntimeBrowserClientPage } from './runtime-browser-page-registry'

export type ClientHostedBrowserRowPublicationHost = {
  listClientPages(worktreeId?: string): readonly RuntimeBrowserClientPage[]
  getClientPage(browserPageId: string): RuntimeBrowserClientPage | undefined
  hasLivePlacement(browserPageId: string): boolean
  resolveDeviceName(pairedDeviceId: string): string | null
  /** Fail-closed: a page shows on the host only from a computer known now to be the owner's. */
  isOwnerDevice(pairedDeviceId: string): boolean
  /** Null while no host renderer is attached; hydration replays the snapshot when one arrives. */
  getEmitter(): ((event: ClientHostedBrowserRowsEvent) => void) | null
}

/** Host rows must publish without RPC subscribers; paired-client snapshot gates cannot govern the host view. */
export class ClientHostedBrowserRowPublisher {
  // Track delivered workspaces so empty rows retract once.
  private readonly publishedWorktreeIds = new Set<string>()

  constructor(private readonly host: ClientHostedBrowserRowPublicationHost) {}

  /** A teammate's own workspace has no host rows: no window shows it. */
  publish(worktreeId: string): void {
    const emit = this.host.getEmitter()
    if (!emit || !windowOwns(worktreeId)) {
      return
    }
    this.publishPages(worktreeId, this.host.listClientPages(worktreeId), emit)
  }

  private publishPages(
    worktreeId: string,
    pages: readonly RuntimeBrowserClientPage[],
    emit: (event: ClientHostedBrowserRowsEvent) => void
  ): void {
    const rows = this.buildRows(pages)
    // Terminal/editor churn also reaches this seam; suppress never-published empty workspaces.
    if (rows.length === 0 && !this.publishedWorktreeIds.has(worktreeId)) {
      return
    }
    if (rows.length === 0) {
      this.publishedWorktreeIds.delete(worktreeId)
    } else {
      this.publishedWorktreeIds.add(worktreeId)
    }
    emit({ worktreeId, rows })
  }

  publishAll(): void {
    const pagesByWorktreeId = new Map<string, RuntimeBrowserClientPage[]>()
    for (const page of this.host.listClientPages()) {
      const pages = pagesByWorktreeId.get(page.workspaceId)
      if (pages) {
        pages.push(page)
      } else {
        pagesByWorktreeId.set(page.workspaceId, [page])
      }
    }
    for (const worktreeId of new Set([...this.publishedWorktreeIds, ...pagesByWorktreeId.keys()])) {
      const emit = this.host.getEmitter()
      if (emit) {
        this.publishPages(worktreeId, pagesByWorktreeId.get(worktreeId) ?? [], emit)
      }
    }
  }

  /** Record hydration as delivery or later empty publication cannot retract the rows. */
  deliverHydrationSnapshot(): ClientHostedBrowserRowsEvent[] {
    const pagesByWorktreeId = new Map<string, RuntimeBrowserClientPage[]>()
    for (const page of this.host.listClientPages()) {
      const pages = pagesByWorktreeId.get(page.workspaceId)
      if (pages) {
        pages.push(page)
      } else {
        pagesByWorktreeId.set(page.workspaceId, [page])
      }
    }
    // Hydration clears/replaces the renderer's rows; replace this set too, healing stale-window deliveries.
    this.publishedWorktreeIds.clear()
    const events = [...pagesByWorktreeId]
      .map(([worktreeId, pages]) => ({ worktreeId, rows: this.buildRows(pages) }))
      .filter((event) => event.rows.length > 0)
    for (const { worktreeId } of events) {
      this.publishedWorktreeIds.add(worktreeId)
    }
    return events
  }

  /** Where one page is open, for a client that shows it as a placeholder: any person's computer. */
  row(browserPageId: string): ClientHostedBrowserRow | undefined {
    const page = this.host.getClientPage(browserPageId)
    return page ? projectClientHostedBrowserRows([page], this.rowSources())[0] : undefined
  }

  private rowSources() {
    return {
      hasLivePlacement: (browserPageId: string) => this.host.hasLivePlacement(browserPageId),
      resolveDeviceName: (pairedDeviceId: string) => this.host.resolveDeviceName(pairedDeviceId)
    }
  }

  private buildRows(
    pages: readonly RuntimeBrowserClientPage[]
  ): ClientHostedBrowserRowsEvent['rows'] {
    // A teammate's page, or one from a computer not known (yet, or any more), opens no tab on the host.
    const hostPages = pages.filter(
      (page) => page.pairedDeviceId !== undefined && this.host.isOwnerDevice(page.pairedDeviceId)
    )
    return projectClientHostedBrowserRows(hostPages, this.rowSources())
  }
}
