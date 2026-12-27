import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import type { BrowserBackend } from '../../../browser/browser-backend'
import { runtimeBrowserEngineSessionTabs } from '../../browser/installation/runtime-browser-commands-factory'
import {
  indexPersistedBrowserTabProps,
  projectHeadlessEngineBrowserTabs,
  projectHeadlessServerBrowserTab
} from './headless-browser-tab-persisted-props'
import { selectServerBrowserTabs } from './server-popup-browser-tabs'

export type HeadlessBrowserTabRowsHost = {
  getOffscreenBackend(): BrowserBackend | null
  getAgentBridge(): AgentBrowserBridge | null
  hasAuthoritativeWindow(): boolean
  getRendererOwnedPageIds(worktreeId: string): Set<string>
  listUnstartedServeTabs: Parameters<typeof selectServerBrowserTabs>[3]
  listClientHostedTabs(worktreeId: string): RuntimeMobileSessionBrowserTab[]
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
}

/** Session rows for browser pages that run outside a renderer. */
export class HeadlessBrowserTabRows {
  constructor(private readonly host: HeadlessBrowserTabRowsHost) {}

  // Offscreen browser pages live outside renderer graphs; expose session rows or snapshots prune them and close fails with tab_not_found.
  build(worktreeId: string, clientPagesOnly = false): RuntimeMobileSessionBrowserTab[] {
    if (clientPagesOnly) {
      return this.host.listClientHostedTabs(worktreeId).map(redactBrowserMetadata)
    }
    const backend = this.host.getOffscreenBackend()
    const rendererPageIds = this.host.getRendererOwnedPageIds(worktreeId)
    // Saved tabs whose page starts on first use are listed as running ones are.
    const serverTabs = selectServerBrowserTabs(
      worktreeId,
      backend,
      this.host.getAgentBridge(),
      (id) => this.host.listUnstartedServeTabs(id),
      rendererPageIds
    )
    const session = serverTabs.length > 0 ? this.host.getWorkspaceSession(worktreeId) : null
    const persistedPropsByPageId = indexPersistedBrowserTabProps(session, worktreeId, serverTabs)
    const publishedServerTabs = serverTabs.map((tab) =>
      projectHeadlessServerBrowserTab(
        tab,
        this.host.getAgentBridge(),
        persistedPropsByPageId.get(tab.browserPageId) ?? null
      )
    )
    const publishedEngineTabs =
      !backend && !this.host.hasAuthoritativeWindow()
        ? projectHeadlessEngineBrowserTabs(
            runtimeBrowserEngineSessionTabs(worktreeId),
            rendererPageIds,
            () => this.host.getWorkspaceSession(worktreeId),
            worktreeId
          )
        : []
    const publishedClientTabs = this.host.listClientHostedTabs(worktreeId)
    return [...publishedServerTabs, ...publishedEngineTabs, ...publishedClientTabs].map(
      redactBrowserMetadata
    )
  }
}
