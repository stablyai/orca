import type { RuntimeBrowserClientPage } from './runtime-browser-client-page'

/** Index membership only. Revisions and placement changes replace the registry's page objects. */
export class RuntimeBrowserPageLists {
  private readonly ids = new Map<string, Set<string>>()

  constructor(private readonly pages: ReadonlyMap<string, RuntimeBrowserClientPage>) {}

  add({ workspaceId, browserPageId }: RuntimeBrowserClientPage): void {
    let list = this.ids.get(workspaceId)
    if (!list) {
      list = new Set()
      this.ids.set(workspaceId, list)
    }
    list.add(browserPageId)
  }

  remove({ workspaceId, browserPageId }: RuntimeBrowserClientPage): void {
    const list = this.ids.get(workspaceId)
    list?.delete(browserPageId)
    if (list?.size === 0) {
      this.ids.delete(workspaceId)
    }
  }

  read(workspaceId: string): RuntimeBrowserClientPage[] {
    const pages: RuntimeBrowserClientPage[] = []
    for (const id of this.ids.get(workspaceId) ?? []) {
      const page = this.pages.get(id)
      if (page) {
        pages.push(page)
      }
    }
    return pages
  }
}
