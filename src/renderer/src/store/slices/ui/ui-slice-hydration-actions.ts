import { normalizeStatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import { parseRightSidebarWidthByPanel } from '#shared/ui-chrome/window-chrome-ui-state-parse'
import type { UISlice } from './ui-slice-contract'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import { normalizeRightSidebarRoute } from '../right-sidebar/right-sidebar-route'
import {
  applyManualRepoOrder,
  normalizeManualRepoOrder
} from '../../../../../shared/repository/manual-repo-order'
import { normalizeFeatureInteractions } from '#shared/feature-education/interactions/feature-interactions'
import { normalizeContextualTourIds } from '../../../../../shared/feature-education/contextual-tours/contextual-tours'
import { normalizeFeatureTipIds } from '../../../../../shared/feature-education/feature-tips'
import { normalizeAgentActivityDisplayMode } from '../../../../../shared/agent-status/presentation/agent-activity-display-mode'
import { normalizeWorktreeCardProperties } from '../../../../../shared/worktree/row-display/card-properties'
import {
  clampWorkspaceBoardColumnWidth,
  clampWorkspaceBoardOpacity,
  normalizeWorkspaceStatuses
} from '../../../../../shared/workspace/status/workspace-statuses'
import { clampMarkdownTocPanelWidth } from '../../../../../shared/editor/markdown/markdown-toc-panel-width'
import { clampNativeChatFontSize } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { clampCombinedDiffFileTreeWidth } from '../../../../../shared/source-control/diff/combined-diff-file-tree-width'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { normalizeUsageMachine } from '../../../../../shared/agent-usage/display/usage-machine'
import { normalizeBrowserPageZoomLevel } from '../../../../../shared/browser/site-settings/browser-page-zoom'
import { normalizeKagiSessionLink } from '../../../../../shared/browser/navigation/browser-url'
import { isReleaseChannel } from '../../../../../shared/updater/release-channel'
import {
  filterSetupScriptPromptDismissalsToValidRepos,
  sanitizeSetupScriptPromptDismissals
} from '../../../runtime/repo-hooks/setup-script-prompt'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import {
  withWslMovedRepoIds,
  withWslMovedSetupScriptDismissals
} from '../../repos/wsl-moved-repo-ui-retention'

import { persistedUIValuesEqual } from '#shared/collections/persisted-ui-equality'
import {
  capturePersistedUIWriteBaseline,
  diffPersistedUIWriteFields,
  PERSISTED_UI_WRITE_BASELINE_FIELDS,
  reconciledPanelWidthsKeepingReference
} from './persisted-ui-write-baseline'
import {
  hydrateTrustedOrcaHooks,
  hydrateUnexpectedSignoutDismissal,
  sanitizeHydratedActiveView,
  sanitizePersistedRepoIds,
  sanitizeWorkspaceCleanupDismissals,
  sanitizePersistedSidebarWidth,
  keepUnchangedHydratedFields,
  hydratedFieldsAreState
} from './ui-slice-hydration-sanitizers'
import {
  hydrateOneShotNoticesSeen,
  hydrateReadAndBotState,
  sanitizeTaskResumeState
} from './ui-slice-bot-sidebar-hydration'
import { hydratePet } from './pet-hydration'
import { hydratePinnedProjects } from './ui-slice-pinned-project-actions'
import { hydrateWslMovedSection } from './ui-slice-wsl-moved-section-actions'
import { hydrateBrowserPaneLayout } from './browser-pane-layout-hydration'
import { hydrateStatusBarItems } from './ui-slice-hydration-status-bar-items'
import { sanitizeActivityBarArrangement } from './ui-slice-hydration-activity-bar'
import { keepOwnPluginPages } from '#shared/ui-chrome/window-chrome-ui-state'
import { hydrateWorkspaceFilters } from './ui-slice-hydration-workspace-filters'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isMainWindow, isTabWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { hydrateChatReadMarks } from './hydrate-chat-read-marks'
import { rebaseWebReadMarks, rebaseWindowActivityMarks } from './activity-mark-write-rebase'
import {
  MAX_LEFT_SIDEBAR_WIDTH,
  MAX_RIGHT_SIDEBAR_WIDTH
} from '../../../../../shared/ui-chrome/window-chrome-ui-state'
/** Builds hydration actions that reconcile authoritative UI state without discarding pending local edits. */
export function createUiHydrationActions(set: AppStoreSet, _get: AppStoreGet): Partial<UISlice> {
  return {
    /** Captures the incoming write baseline before overlaying dirty or in-flight local fields. */
    hydratePersistedUI: (ui, source = 'sync') =>
      set((s) => {
        const manualRepoOrder = normalizeManualRepoOrder(ui.manualRepoOrder)
        const orderedRepos = applyManualRepoOrder(s.repos, manualRepoOrder)
        const listedRepoIds = new Set(s.repos.map((repo) => repo.id))
        // An empty catalog keeps everything; otherwise a moved repo whose host has not loaded stays.
        const validRepoIds =
          listedRepoIds.size === 0
            ? listedRepoIds
            : withWslMovedRepoIds(listedRepoIds, s.wslMovedProjects)
        const validRepoHostIdentities = new Set(s.repos.map(getRepoHostIdentity))
        const persistedFilterRepoIds = sanitizePersistedRepoIds(ui.filterRepoIds)
        const persistedAgentsFilterRepoIds = sanitizePersistedRepoIds(ui.agentsFilterRepoIds)
        // Migration: one-shot old-'recent'→'smart' runs in main (_sortBySmartMigrated), not here, so a deliberate 'recent' choice survives restart.
        const sortBy = ui.sortBy
        const web = isWebClientLocation()
        const statusBarItemsWithGrok = hydrateStatusBarItems(ui, { applyDefaults: !web })
        const preserveAgentsReadFilter =
          source === 'startup-fallback' ||
          (source === 'startup' && s.agentsReadFilterStartupState === 'overridden')
        const nextAgentsReadFilterStartupState =
          source === 'startup' || source === 'startup-fallback'
            ? ('settled' as const)
            : s.agentsReadFilterStartupState
        const hydrated = {
          // Why: persisted widths may be stale/corrupt/hand-edited; clamp during hydration so invalid values can't break layout.
          sidebarWidth: sanitizePersistedSidebarWidth(
            ui.sidebarWidth,
            s.sidebarWidth,
            MAX_LEFT_SIDEBAR_WIDTH
          ),
          rightSidebarWidthByPanel:
            parseRightSidebarWidthByPanel(ui.rightSidebarWidthByPanel) ?? {},
          rightSidebarWidth: sanitizePersistedSidebarWidth(
            ui.rightSidebarWidth,
            s.rightSidebarWidth,
            MAX_RIGHT_SIDEBAR_WIDTH
          ),
          markdownTocPanelWidth: clampMarkdownTocPanelWidth(
            ui.markdownTocPanelWidth,
            undefined,
            s.markdownTocPanelWidth
          ),
          combinedDiffFileTreeWidth: clampCombinedDiffFileTreeWidth(
            ui.combinedDiffFileTreeWidth,
            undefined,
            s.combinedDiffFileTreeWidth
          ),
          sidebarOpen: typeof ui.sidebarOpen === 'boolean' ? ui.sidebarOpen : !isTabWindow(),
          rightSidebarOpen:
            typeof ui.rightSidebarOpen === 'boolean' ? ui.rightSidebarOpen : !isTabWindow(),
          ...normalizeRightSidebarRoute(ui.rightSidebarTab),
          ...sanitizeActivityBarArrangement(ui, s),
          groupBy: (ui.groupBy as UISlice['groupBy'] | 'parent') === 'parent' ? 'repo' : ui.groupBy,
          sortBy,
          // Why: main-process getUI() already normalized this (defaulting to 'manual'); read it through without migrating.
          projectOrderBy: ui.projectOrderBy,
          // Why: Active-only was retired; force the old flag off so an old profile can't invisibly narrow the workspace list.
          showActiveOnly: false,
          ...hydrateWorkspaceFilters(
            ui,
            s,
            validRepoIds,
            { persistedFilterRepoIds, persistedAgentsFilterRepoIds },
            manualRepoOrder,
            orderedRepos
          ),
          ...(preserveAgentsReadFilter ? { agentsReadFilter: s.agentsReadFilter } : {}),
          agentsReadFilterStartupState: nextAgentsReadFilterStartupState,
          collapsedGroups: new Set(ui.collapsedGroups ?? []),
          uiZoomLevel: ui.uiZoomLevel ?? 0,
          editorFontZoomLevel: ui.editorFontZoomLevel ?? 0,
          nativeChatFontSize:
            typeof ui.nativeChatFontSize === 'number' && Number.isFinite(ui.nativeChatFontSize)
              ? clampNativeChatFontSize(ui.nativeChatFontSize)
              : source === 'sync'
                ? s.nativeChatFontSize
                : null,
          worktreeCardProperties: normalizeWorktreeCardProperties(ui.worktreeCardProperties),
          _worktreeCardModeDefaulted: ui._worktreeCardModeDefaulted === true,
          showAgentModels: ui.showAgentModels === true,
          agentActivityDisplayMode: normalizeAgentActivityDisplayMode(ui.agentActivityDisplayMode),
          workspaceStatuses: normalizeWorkspaceStatuses(ui.workspaceStatuses),
          workspaceBoardOpacity: clampWorkspaceBoardOpacity(ui.workspaceBoardOpacity),
          workspaceBoardColumnWidth: clampWorkspaceBoardColumnWidth(ui.workspaceBoardColumnWidth),
          syncTaskStatusFromWorkspaceBoard: ui.syncTaskStatusFromWorkspaceBoard === true,
          statusBarItems: statusBarItemsWithGrok,
          statusBarVisible: ui.statusBarVisible ?? true,
          usagePercentageDisplay: normalizeUsagePercentageDisplay(ui.usagePercentageDisplay),
          statusBarUsageMode: normalizeStatusBarUsageMode(ui.statusBarUsageMode),
          usageMachine: normalizeUsageMachine(ui.usageMachine),
          statusBarUsageFormat: normalizeStatusBarUsageFormat(ui.statusBarUsageFormat),
          ...hydratePet(ui),
          dismissedUpdateVersion: ui.dismissedUpdateVersion ?? null,
          ...hydrateUnexpectedSignoutDismissal(s, ui.dismissedUnexpectedSignoutVersion),
          // Reject channels unknown to this build; activeChannel falls back only on null, otherwise leaking invalid values to listBuilds/controls.
          releaseChannelOverride: isReleaseChannel(ui.releaseChannelOverride)
            ? ui.releaseChannelOverride
            : null,
          updateReassuranceSeen: ui.updateReassuranceSeen ?? false,
          seenMacosUpdateRequirement: ui.seenMacosUpdateRequirement ?? null,
          osc52ClipboardDefaultOnNoticePending: ui.osc52ClipboardDefaultOnNoticePending === true,
          browserDefaultUrl: ui.browserDefaultUrl ?? null,
          browserDefaultSearchEngine: ui.browserDefaultSearchEngine ?? null,
          browserDefaultZoomLevel: normalizeBrowserPageZoomLevel(ui.browserDefaultZoomLevel),
          browserKagiSessionLink: normalizeKagiSessionLink(ui.browserKagiSessionLink ?? ''),
          ...hydrateBrowserPaneLayout(ui),
          taskResumeState: sanitizeTaskResumeState(ui.taskResumeState),
          featureTipsSeenIds: normalizeFeatureTipIds(ui.featureTipsSeenIds),
          featureInteractions: normalizeFeatureInteractions(ui.featureInteractions),
          contextualToursSeenIds: normalizeContextualTourIds(ui.contextualToursSeenIds),
          contextualToursAutoEligible:
            typeof ui.contextualToursAutoEligible === 'boolean'
              ? ui.contextualToursAutoEligible
              : null,
          trustedOrcaHooks: hydrateTrustedOrcaHooks(ui.trustedOrcaHooks, validRepoIds),
          setupScriptPromptDismissedRepoIds:
            validRepoHostIdentities.size === 0
              ? sanitizeSetupScriptPromptDismissals(ui.setupScriptPromptDismissedRepoIds)
              : withWslMovedSetupScriptDismissals(
                  ui.setupScriptPromptDismissedRepoIds,
                  filterSetupScriptPromptDismissalsToValidRepos(
                    ui.setupScriptPromptDismissedRepoIds,
                    validRepoHostIdentities
                  ),
                  s.wslMovedProjects
                ),
          setupGuideSidebarDismissed: ui.setupGuideSidebarDismissed === true,
          setupGuideBrowserMilestoneMigrated: ui.setupGuideBrowserMilestoneMigrated === true,
          setupGuideBrowserMilestoneLegacyComplete:
            ui.setupGuideBrowserMilestoneLegacyComplete === true,
          browserImportHintHidden: ui.browserImportHintHidden === true,
          mobileEmulatorTabIntroDismissed: ui.mobileEmulatorTabIntroDismissed === true,
          mobileEmulatorAgentSetupDismissed: ui.mobileEmulatorAgentSetupDismissed === true,
          // Absent means a profile saved before the settle rule; only new profiles start false.
          onboardingSettled: ui.onboardingSettled !== false,
          localBaseRefSuggestionFirstSkipped: ui.localBaseRefSuggestionFirstSkipped !== false,
          ...hydrateOneShotNoticesSeen(ui),
          ...hydrateWslMovedSection(ui),
          ...hydratePinnedProjects(ui, s.pinnedProjectIds),
          ...hydrateReadAndBotState(ui, s.botItemActivityMarks, s.activityMarkSeeds),
          workspaceCleanupDismissals: sanitizeWorkspaceCleanupDismissals(
            ui.workspaceCleanup?.dismissals
          ),
          // Why: restore only on startup; on 'sync' broadcasts it would clobber the window's current per-window view.
          activeView: source === 'sync' ? s.activeView : sanitizeHydratedActiveView(ui.activeView),
          persistedUIReady: true
        }
        keepUnchangedHydratedFields(s, hydrated as Partial<UISlice>)
        // Capture authoritative baseline before overlaying dirty/in-flight local fields or their diff vanishes (STA-5781). Nonnumeric width fallback may differ from main until the next drag.
        const authoritative = capturePersistedUIWriteBaseline(hydrated)
        const previousBaseline = s.persistedUIWriteBaseline
        const local = capturePersistedUIWriteBaseline(s)
        const pending = previousBaseline ? diffPersistedUIWriteFields(local, previousBaseline) : {}
        const { baseline: nextWriteBaseline, localMarks } = hydrateChatReadMarks(
          s,
          authoritative,
          pending,
          web
        )
        hydrated.acknowledgedAgentsByPaneKey = nextWriteBaseline.acknowledgedAgentsByPaneKey
        hydrated.activityClearedAtByPaneKey = nextWriteBaseline.activityClearedAtByPaneKey
        hydrated.manuallyUnreadTurnsByPaneKey = nextWriteBaseline.manuallyUnreadTurnsByPaneKey
        if (previousBaseline && isMainWindow()) {
          // Another window saves the lists it loaded, which can predate this window's plugin page changes.
          Object.assign(hydrated, keepOwnPluginPages(hydrated, s))
        }
        // Panel widths reconcile per panel: start from the incoming map and overlay only the panels
        // edited locally, so a desktop window's pending resize of one panel does not replace a web
        // client's newer width for another. In-flight width entries keep their local value even when
        // flipped back to the previous baseline (that diff is empty) until the write settles.
        const { rightSidebarWidthByPanel: _pendingWidths, ...pendingOther } = pending
        Object.assign(hydrated, pendingOther, localMarks)
        const reconciledWidths = reconciledPanelWidthsKeepingReference(
          hydrated.rightSidebarWidthByPanel,
          local.rightSidebarWidthByPanel,
          previousBaseline?.rightSidebarWidthByPanel,
          s.persistedUIWriteInFlightPanelWidths,
          s.rightSidebarWidthByPanel
        )
        if (!persistedUIValuesEqual(hydrated.rightSidebarWidthByPanel, reconciledWidths)) {
          hydrated.rightSidebarWidthByPanel = reconciledWidths
        }
        // In-flight fields too: a flip-back to the baseline value diffs empty. Widths are handled
        // per panel above, since a whole-field override would restore panels this window did not edit.
        for (const field of PERSISTED_UI_WRITE_BASELINE_FIELDS) {
          if (field === 'rightSidebarWidthByPanel') {
            continue
          }
          if (s.persistedUIWriteInFlightCounts[field]) {
            Object.assign(hydrated, { [field]: local[field] })
          }
        }
        if (s.appRailPreview) {
          // Keep the preview visible while a synced sidebar preference updates its return point.
          if (s.appRailPreview.sidebarOpen !== hydrated.sidebarOpen) {
            Object.assign(hydrated, {
              appRailPreview: { ...s.appRailPreview, sidebarOpen: hydrated.sidebarOpen }
            })
          }
          hydrated.sidebarOpen = s.sidebarOpen
        }
        if (s.rightSidebarOpenBeforeBots !== null) {
          // A bot page keeps its own panel and tab; the workspace choices wait until bots are left.
          Object.assign(hydrated, {
            rightSidebarOpen: s.rightSidebarOpen,
            rightSidebarOpenBeforeBots: hydrated.rightSidebarOpen,
            rightSidebarTab: s.rightSidebarTab,
            rightSidebarTabBeforeBots: hydrated.rightSidebarTab
          })
        }
        if (!web && previousBaseline) {
          // Per key, not whole: a kept local record would resend what the host evicted and drop other devices' marks.
          Object.assign(hydrated, rebaseWindowActivityMarks(s, previousBaseline, nextWriteBaseline))
        } else if (previousBaseline) {
          hydrated.acknowledgedAgentsByPaneKey = rebaseWebReadMarks(
            s.acknowledgedAgentsByPaneKey,
            previousBaseline.acknowledgedAgentsByPaneKey,
            nextWriteBaseline.acknowledgedAgentsByPaneKey
          )
        }
        // Identical hydration preserves root identity; advance only baseline keys on baseline movement so acks cannot erase remote edits or spur redundant resends.
        const writeBaselineMoved =
          !previousBaseline ||
          Object.keys(diffPersistedUIWriteFields(nextWriteBaseline, previousBaseline)).length > 0
        const nextWriteBaselineGeneration = writeBaselineMoved
          ? s.persistedUIWriteBaselineGeneration + 1
          : s.persistedUIWriteBaselineGeneration
        if (hydratedFieldsAreState(s, hydrated as Partial<UISlice>)) {
          if (!writeBaselineMoved) {
            return s
          }
          return {
            persistedUIWriteBaseline: nextWriteBaseline,
            persistedUIWriteBaselineGeneration: nextWriteBaselineGeneration
          }
        }
        return {
          ...hydrated,
          persistedUIWriteBaseline: nextWriteBaseline,
          persistedUIWriteBaselineGeneration: nextWriteBaselineGeneration
        } as Partial<AppState>
      })
  }
}
