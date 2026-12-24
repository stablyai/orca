import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeBrowserClientPage } from './runtime-browser-client-page'
import type { getRuntimeBrowserPageRegistry } from './runtime-browser-page-registry'
import {
  persistClientHostedBrowserPages,
  rehydrateClientHostedBrowserPages
} from './client-hosted-browser-page-persistence'
import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

export type ClientHostedBrowserPageSavesHost = {
  getStore(): RuntimeStore | null
  getRegistry(): ReturnType<typeof getRuntimeBrowserPageRegistry>
  /** Whoever's list holds it: only for keeping the records. */
  listEveryPage(): readonly RuntimeBrowserClientPage[]
  getWorkspaceSession(list: string): WorkspaceSessionState | null
  setWorkspaceSession(list: string, session: WorkspaceSessionState): void
}

/** Keeps client-hosted browser pages in the saved sessions of the lists that show them. */
export class ClientHostedBrowserPageSaves {
  /** Lists whose saved session may still hold pages, so a list that lost its last page is saved once more. */
  private readonly savedLists = new Set<string>()

  constructor(private readonly host: ClientHostedBrowserPageSavesHost) {}

  /** Rehydrate before attach; fleet restarts can kill client guests too, leaving only persisted page records.
   * Startup owns ordering and I/O so runtime construction stays free of persistence reads. */
  rehydrate(): void {
    const store = this.host.getStore()
    if (!store?.getWorkspaceSession) {
      return
    }
    try {
      const registry = this.host.getRegistry()
      const liveRepoIds = new Set((store.getRepos?.() ?? []).map((repo) => repo.id))
      rehydrateClientHostedBrowserPages(registry, {
        listWorkspaceSessions: () => this.listSessionPartitions(),
        // Match hydration's repo discriminant: stale sessions for removed repos must not resurrect tabs.
        isKnownWorktree: (worktreeId) => {
          const ownerRepoId = splitWorktreeIdForFilesystem(worktreeId)?.repoId
          return !ownerRepoId || liveRepoIds.has(ownerRepoId)
        }
      })
      for (const page of this.host.listEveryPage()) {
        this.savedLists.add(page.workspaceId)
      }
    } catch (error) {
      console.warn('[browser-host-lease] client page rehydration failed:', error)
    }
  }

  /** Skip session reads for workspaces without client pages on this hot terminal/editor-change seam.
   *  A Home saves its teammates' own workspaces' pages too, each in their partition. */
  save(worktreeId: string): void {
    const registry = this.host.getRegistry()
    const lists = new Set([worktreeId])
    for (const id of [
      ...this.savedLists,
      ...this.host.listEveryPage().map((page) => page.workspaceId)
    ]) {
      if (toWireWorkspaceId(id) === worktreeId) {
        lists.add(id)
      }
    }
    for (const list of lists) {
      this.saveList(list, registry.pagesOf(list))
    }
  }

  private saveList(list: string, pages: readonly RuntimeBrowserClientPage[]): void {
    const hasPages = pages.length > 0
    if (!hasPages && !this.savedLists.has(list)) {
      return
    }
    if (hasPages) {
      this.savedLists.add(list)
    } else {
      this.savedLists.delete(list)
    }
    persistClientHostedBrowserPages(this.host, pages, list)
  }

  private listSessionPartitions(): WorkspaceSessionState[] {
    const hostIds = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
    for (const repo of this.host.getStore()?.getRepos?.() ?? []) {
      hostIds.add(getRepoExecutionHostId(repo))
    }
    // The teammates' partition saves their own workspaces' pages.
    return [...hostIds, TEAMMATE_HOMES_SESSION_PARTITION].flatMap((hostId) => {
      const session = this.host.getStore()?.getWorkspaceSession?.(hostId)
      return session ? [session] : []
    })
  }

  /** Saves every list that holds client pages now or held them at its last save. */
  saveAll(): void {
    for (const id of new Set([
      ...this.savedLists,
      ...this.host.listEveryPage().map((page) => page.workspaceId)
    ])) {
      this.save(id)
    }
  }
}
