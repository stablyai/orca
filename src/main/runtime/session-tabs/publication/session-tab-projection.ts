import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { endedByUser } from '../../../agent-hooks/server/panes/pane-agent-identity'
import { createLazyRuntimeBrowserEngineSessionTabsReader } from '../../browser/installation/runtime-browser-commands-factory'
import { inlineRuntimeBrowserTabFavicons } from '../../session-lifecycle/projection/browser-tab-favicon-data-urls'
import type { HostMobileTerminalTheme } from '../../session-lifecycle/projection/host-mobile-terminal-theme'
import {
  createMobileTerminalPtyLookup,
  type MobileTerminalPtyLookup
} from '../../session-lifecycle/projection/mobile-terminal-pty-lookup'
import { mobileTerminalTabPaneKey } from '../../session-lifecycle/projection/mobile-terminal-tab-pane-key'
import type { RuntimeMobileSessionProjectionHost } from '../../session-lifecycle/projection/runtime-mobile-session-projection-contract'
import { titledSessionTabs } from '../../session-lifecycle/projection/titled-session-tabs'
import type { HeldTabLists } from './held-tab-lists'
import { listedBrowserTabsByPageId } from './listed-browser-tabs'
import { MobileTabAgentStatus } from './mobile-tab-agent-status'
import { pruneTabGroupLayout } from './pruned-tab-group-layout'
import {
  collectReturnedSessionTabIds,
  sanitizeMobileSessionTabGroups
} from './returned-session-tab-groups'
import type { SessionTabListsDeps } from './session-tab-lists-contract'
import type { SessionTabsFrameCacheInputs } from './session-tabs-inventory-frame-coalescer'
import type { SessionTitlePublishers } from './session-title-publisher'

type ProjectionSources = {
  readonly lists: HeldTabLists
  readonly titles: SessionTitlePublishers
  readonly theme: HostMobileTerminalTheme
  captureMainOwnership(): (worktreeId: string) => boolean
}

/** Turns the rows main holds into what a client may see: titled, themed, and with live agent status. */
export class SessionTabProjection {
  private readonly agentStatus: MobileTabAgentStatus

  constructor(
    private readonly deps: Pick<
      SessionTabListsDeps,
      'host' | 'records' | 'ptyHost' | 'sessions' | 'agents' | 'browser' | 'registry'
    >,
    private readonly sources: ProjectionSources
  ) {
    this.agentStatus = new MobileTabAgentStatus(deps.records)
  }

  toResult(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    projectionHost?: RuntimeMobileSessionProjectionHost
  ): RuntimeMobileSessionTabsResult {
    return this.projectRows(this.sources.lists.settleOwedVersion(snapshot), projectionHost)
  }

  savedWorkspaceTabs(workspaceId: string): () => Tab[] | undefined {
    return () =>
      this.deps.sessions.getWorkspaceSessionForWorktree(workspaceId)?.unifiedTabs?.[workspaceId]
  }

  /** What decides whether a frame built earlier may be sent again. */
  frameCacheInputs(): SessionTabsFrameCacheInputs {
    return {
      readHostMobileTerminalTheme: () => this.sources.theme.read(),
      readLivePtyWorktrees: () => this.createPtyLookup().liveWorktrees(),
      savedWorkspaceTabsForWorktree: (worktreeId) => this.savedWorkspaceTabs(worktreeId)(),
      projectFresh: (rows, projectionHost) => this.projectRows(rows, projectionHost),
      canVerifyOracle:
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        // A test that replaces the projection has frames the oracle cannot rebuild.
        this.toResult === SessionTabProjection.prototype.toResult
    }
  }

  createPtyLookup(): MobileTerminalPtyLookup {
    const { records } = this.deps
    return createMobileTerminalPtyLookup(
      {
        getById: (ptyId) => records.ptysById.get(ptyId),
        listAll: () => records.ptysById.values()
      },
      () => records.captureTerminalPaneReader(),
      mobileTerminalTabPaneKey
    )
  }

  /** What one pass over many rows reads: the PTY index and main's ownership are taken once for all of them. */
  captureHost(ptyLookup = this.createPtyLookup()): RuntimeMobileSessionProjectionHost {
    const { records, agents, browser } = this.deps
    const { titles, theme } = this.sources
    const mainWrites = this.sources.captureMainOwnership()
    const engineTabs = createLazyRuntimeBrowserEngineSessionTabsReader()
    return {
      ...this.providerRowReaders(),
      ...this.terminalReaders(ptyLookup),
      getRendererStatus: (paneKey) => agents.paneAgentStatuses.windowStatus(paneKey),
      tabs: records.windowTabs,
      leaves: records.leaves,
      ptysById: records.ptysById,
      getLeafKey: (tabId, leafId) => records.getLeafKey(tabId, leafId),
      isSessionTitlePublisher: (worktreeId, surfaceId) =>
        titles.resolvesTitleOf(worktreeId, surfaceId, mainWrites(worktreeId)),
      getLiveBrowserTabs: (worktreeId) =>
        listedBrowserTabsByPageId(this.deps, worktreeId, engineTabs),
      isRendererOwnedMobileBrowserTab: (...row) =>
        browser.mobileBrowserTabs.isRendererOwned(...row),
      paneResumeRetired: (paneKey) => endedByUser(agents.readPaneAgentIdentity(paneKey)),
      sanitizeGroups: sanitizeMobileSessionTabGroups,
      pruneGroupLayout: pruneTabGroupLayout,
      collectTabIds: collectReturnedSessionTabIds,
      hostTerminalTheme: theme.read
    }
  }

  private projectRows(
    rows: RuntimeMobileSessionTabsSnapshot,
    projectionHost?: RuntimeMobileSessionProjectionHost
  ): RuntimeMobileSessionTabsResult {
    const { store, service } = this.deps.host
    return titledSessionTabs(
      store,
      inlineRuntimeBrowserTabFavicons(service, rows),
      this.savedWorkspaceTabs(rows.worktree),
      () => projectionHost ?? this.captureHost()
    )
  }

  private providerRowReaders() {
    const { inputs } = this.deps.host
    return {
      getProviderSessionRows: (paneKey) => inputs.getAgentProviderSessionRowsForPane?.(paneKey),
      getProviderSessionSnapshot: () => inputs.getAgentProviderSessionSnapshot?.() ?? [],
      getStatusRows: (paneKey, terminalHandle) =>
        inputs.getPublicAgentStatusSnapshotForPane?.(paneKey, terminalHandle) ?? []
    } satisfies Partial<RuntimeMobileSessionProjectionHost>
  }

  private terminalReaders(ptyLookup: MobileTerminalPtyLookup) {
    const { records, ptyHost, registry } = this.deps
    return {
      findPty: (...row) => ptyLookup.findPty(...row),
      getPtyAvailability: (ptyId) => ptyHost.ptyController?.getPtyAvailability?.(ptyId) ?? null,
      getTrackedTitle: (ptyId) => records.terminalTitles.unpersisted(ptyId),
      getTitleDisplayClear: (ptyId) => records.terminalTitles.displayClear(ptyId),
      getUntypedLaunchSessionOptions: (pty) =>
        records.terminalRunFacts.readUntypedLaunchSessionOptions(pty.ptyId, pty.incarnationId),
      issuePtyHandle: (pty) => records.issuePtyHandle(pty),
      recordPty: (ptyId, worktreeId, state) => {
        const recorded = registry().recordPtyWorktree(ptyId, worktreeId, state)
        ptyLookup.invalidate()
        return recorded
      },
      getRetainedStatus: (paneKey, pty, _tab, getRows) =>
        this.agentStatus.freshRow(paneKey, pty, getRows),
      buildPtyStatus: (...status) => {
        const result = this.agentStatus.build(...status)
        const row = result.agentStatus
        if (row?.mainAgent?.outcome === 'failure') {
          row.switchAlertAt = this.deps.agents.agentTransitions.switchAlertStamp?.(
            row.paneKey,
            row.turnEndedAt ?? row.mainAgent.stateStartedAt
          )
        }
        return result
      }
    } satisfies Partial<RuntimeMobileSessionProjectionHost>
  }
}
