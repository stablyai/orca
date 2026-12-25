import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged } from '../../session-tabs/publication/session-tabs-change-publication'
import type {
  RuntimeMarkdownReadTabResult,
  RuntimeMarkdownSaveTabResult
} from '../../../../shared/editor/markdown/mobile-markdown-document'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { ListedMarkdownTab, MarkdownTabDiskHost } from './markdown-tab-disk-documents'
import type { createMarkdownTabDiskHost } from './markdown-tab-disk-host'
import { RuntimeHeadlessTerminalTabTitles } from '../../session-tabs/publication/headless-terminal-tab-titles'
export abstract class RuntimeMarkdownTabOperations extends RuntimeHeadlessTerminalTabTitles {
  abstract resolveRuntimeFileTarget(worktreeSelector: string): Promise<{
    worktree: ResolvedWorktree
    executionHostId: ExecutionHostId
  }>

  protected abstract resolveMobileMarkdownWorktreeId(
    ...args: Parameters<
      OrcaRuntimeWithScheduleMobileSessionTabsChanged['resolveMobileMarkdownWorktreeId']
    >
  ): ReturnType<OrcaRuntimeWithScheduleMobileSessionTabsChanged['resolveMobileMarkdownWorktreeId']>

  async readMobileMarkdownTab(
    worktreeSelector: string,
    tabId: string
  ): Promise<RuntimeMarkdownReadTabResult> {
    const [worktreeId, { readMarkdownTabFromDisk }, { createMarkdownTabDiskHost }] =
      await Promise.all([
        this.resolveMobileMarkdownWorktreeId(worktreeSelector, tabId),
        import('./markdown-tab-disk-documents'),
        import('./markdown-tab-disk-host')
      ])
    return await readMarkdownTabFromDisk(
      this.markdownTabDiskHost(createMarkdownTabDiskHost),
      worktreeId,
      this.listedMarkdownTab(worktreeId, tabId)
    )
  }

  async saveMobileMarkdownTab(
    worktreeSelector: string,
    tabId: string,
    baseVersion: string,
    content: string
  ): Promise<RuntimeMarkdownSaveTabResult> {
    const [worktreeId, { saveMarkdownTabToDisk }, { createMarkdownTabDiskHost }] =
      await Promise.all([
        this.resolveMobileMarkdownWorktreeId(worktreeSelector, tabId),
        import('./markdown-tab-disk-documents'),
        import('./markdown-tab-disk-host')
      ])
    return await saveMarkdownTabToDisk(
      this.markdownTabDiskHost(createMarkdownTabDiskHost),
      worktreeId,
      this.listedMarkdownTab(worktreeId, tabId),
      baseVersion,
      content
    )
  }

  private listedMarkdownTab(worktreeId: string, tabId: string): ListedMarkdownTab {
    const tab = this.mobileSessionTabsByWorktree
      .get(worktreeId)
      ?.tabs.find((candidate) => candidate.type === 'markdown' && candidate.id === tabId)
    if (tab?.type !== 'markdown') {
      throw new Error('tab_not_found')
    }
    return tab
  }

  private markdownTabDiskHost(createHost: typeof createMarkdownTabDiskHost): MarkdownTabDiskHost {
    return createHost({
      requireStore: () => this.requireStore(),
      getWorkspaceSessionForWorktree: (worktreeId) =>
        this.getWorkspaceSessionForWorktree(worktreeId),
      resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
      callEnvironment: (environmentId, method, params, expectedPairingRevision) =>
        this.callOrchestrationWorkerServer(
          environmentId,
          method,
          params,
          undefined,
          undefined,
          expectedPairingRevision === undefined
            ? undefined
            : { expectedEnvironmentPairingRevision: expectedPairingRevision }
        ),
      environmentPairingRevision: async (environmentId) =>
        (await this.resolveOrchestrationWorkerServer(environmentId)).pairingRevision
    })
  }
}
