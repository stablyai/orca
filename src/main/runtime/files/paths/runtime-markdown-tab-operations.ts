import type {
  RuntimeMarkdownReadTabResult,
  RuntimeMarkdownSaveTabResult
} from '../../../../shared/editor/markdown/mobile-markdown-document'
import type { ListedMarkdownTab } from './markdown-tab-disk-documents'
import type { MarkdownTabDiskRuntime } from './markdown-tab-disk-host'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type MobileMarkdownTabsHost = {
  resolveWorktreeId(worktreeSelector: string): Promise<string>
  getSnapshot(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  disk: MarkdownTabDiskRuntime
}

/** A client's reads and saves of the Markdown tabs its session lists, straight from disk. */
export class MobileMarkdownTabs {
  constructor(private readonly host: MobileMarkdownTabsHost) {}

  async read(worktreeSelector: string, tabId: string): Promise<RuntimeMarkdownReadTabResult> {
    const [worktreeId, { readMarkdownTabFromDisk }, { createMarkdownTabDiskHost }] =
      await Promise.all([
        this.resolveWorktreeListing(worktreeSelector, tabId),
        import('./markdown-tab-disk-documents'),
        import('./markdown-tab-disk-host')
      ])
    return await readMarkdownTabFromDisk(
      createMarkdownTabDiskHost(this.host.disk),
      worktreeId,
      this.listedMarkdownTab(worktreeId, tabId)
    )
  }

  async save(
    worktreeSelector: string,
    tabId: string,
    baseVersion: string,
    content: string
  ): Promise<RuntimeMarkdownSaveTabResult> {
    const [worktreeId, { saveMarkdownTabToDisk }, { createMarkdownTabDiskHost }] =
      await Promise.all([
        this.resolveWorktreeListing(worktreeSelector, tabId),
        import('./markdown-tab-disk-documents'),
        import('./markdown-tab-disk-host')
      ])
    return await saveMarkdownTabToDisk(
      createMarkdownTabDiskHost(this.host.disk),
      worktreeId,
      this.listedMarkdownTab(worktreeId, tabId),
      baseVersion,
      content
    )
  }

  private async resolveWorktreeListing(worktreeSelector: string, tabId: string): Promise<string> {
    const worktreeId = await this.host.resolveWorktreeId(worktreeSelector)
    this.listedMarkdownTab(worktreeId, tabId)
    return worktreeId
  }

  private listedMarkdownTab(worktreeId: string, tabId: string): ListedMarkdownTab {
    const tab = this.host
      .getSnapshot(worktreeId)
      ?.tabs.find((candidate) => candidate.type === 'markdown' && candidate.id === tabId)
    if (tab?.type !== 'markdown') {
      throw new Error('tab_not_found')
    }
    return tab
  }
}
