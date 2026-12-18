import { normalizeTerminalLayoutSnapshot } from '@/components/terminal-pane/layout/terminal-layout-normalization'
import { sanitizeTerminalLayoutPaneTitles } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-title-sanitization'
import type { AppState } from '@/store/types'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { TerminalLayoutSnapshot } from '../../../../shared/workspace-layout/terminal-tab-types'
import {
  isNativeChatTabWideFallbackSafe,
  nativeChatLaunchAgentForLeaf
} from '../../components/native-chat/pane/routing/native-chat-leaf-routing'
import type { MobileSessionWorktreeInputs } from './types'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  mobileTerminalSurfaceId,
  rendererTerminalBinding,
  getRuntimeLeafIdsForTerminal,
  resolveMobileTabWideAgentHintLeafId,
  isUnifiedTabActiveInActiveGroup
} from './mobile-session-surfaces'
import {
  applyPlainShellDisambiguation,
  type PlainShellDisambiguatedLabel
} from '../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import { resolveTerminalLayoutRoot } from '../hosted-terminals/actions/remote-terminal-layout-resolution'

export function buildMobileTerminalSurfaceTabs(
  inputs: MobileSessionWorktreeInputs,
  terminal: NonNullable<AppState['tabsByWorktree'][string]>[number],
  unifiedTabId?: string,
  disambiguatedTitle?: PlainShellDisambiguatedLabel
): RuntimeMobileSessionSnapshotTab[] {
  const capture = inputs.mountedSurfaceCaptureByTabId.get(terminal.id)
  const isDesktopTabActive = unifiedTabId
    ? isUnifiedTabActiveInActiveGroup(inputs, unifiedTabId)
    : inputs.activeTerminalTabId === terminal.id
  const savedLayout = inputs.terminalLayoutByTabId.get(terminal.id)
  const leafIds = getRuntimeLeafIdsForTerminal(capture, savedLayout)
  const launchAgentLeafId = resolveMobileTabWideAgentHintLeafId(capture, savedLayout)
  const activeLeafId = capture?.hasLiveActivePane
    ? capture.liveActiveLeafId
    : (savedLayout?.activeLeafId ?? leafIds[0] ?? null)
  const paneTitles = inputs.paneTitlesByTabId.get(terminal.id) ?? {}
  const sanitizedSavedLayout = savedLayout
    ? sanitizeTerminalLayoutPaneTitles(savedLayout, terminal)
    : undefined
  const savedPtyIdsByLeafId = sanitizedSavedLayout?.ptyIdsByLeafId ?? {}
  const liveLayoutRoot = capture?.liveLayoutRoot ?? null
  const parentLayout = normalizeTerminalLayoutSnapshot({
    // Live DOM is authoritative when mounted; use saved tree otherwise.
    root: resolveTerminalLayoutRoot({
      authoritativeRoot: liveLayoutRoot,
      existingRoot: sanitizedSavedLayout?.root,
      leafIds,
      onSynthesize: (leafCount) =>
        console.warn(
          `[sync-runtime-graph] synthesized a parentLayout split direction for ${leafCount} leaves no live or saved tree placed`
        )
    }),
    activeLeafId,
    expandedLeafId: sanitizedSavedLayout?.expandedLeafId ?? null,
    ...(sanitizedSavedLayout?.chatLeafId ? { chatLeafId: sanitizedSavedLayout.chatLeafId } : {}),
    ...(Object.keys(savedPtyIdsByLeafId).length > 0 ? { ptyIdsByLeafId: savedPtyIdsByLeafId } : {}),
    ...(sanitizedSavedLayout?.titlesByLeafId
      ? { titlesByLeafId: sanitizedSavedLayout.titlesByLeafId }
      : {})
  } satisfies TerminalLayoutSnapshot).snapshot
  // The tab's Chat/terminal choice, so phones and paired desktops open it the way this window shows it.
  const viewMode =
    (unifiedTabId
      ? inputs.unifiedTabs.find((tab) => tab.id === unifiedTabId)?.viewMode
      : undefined) ?? terminal.viewMode

  return leafIds.map((leafId) => {
    const numericPaneId = capture?.numericPaneIdByLeafId.get(leafId) ?? null
    const ptyId = rendererTerminalBinding(
      numericPaneId,
      numericPaneId === null ? null : capture?.ptyIdByNumericPaneId.get(numericPaneId),
      savedPtyIdsByLeafId[leafId],
      leafIds.length,
      terminal.ptyId
    )
    const legacyPaneId = numericPaneId === null ? /^pane:(\d+)$/.exec(leafId)?.[1] : null
    const paneTitle =
      numericPaneId !== null
        ? paneTitles[numericPaneId]
        : legacyPaneId
          ? paneTitles[Number(legacyPaneId)]
          : undefined
    const leafTitle = paneTitle?.trim() || sanitizedSavedLayout?.titlesByLeafId?.[leafId]?.trim()
    const paneKey = isTerminalLeafId(leafId) ? makePaneKey(terminal.id, leafId) : null
    const tabWideFallbackSafe =
      isNativeChatTabWideFallbackSafe(parentLayout) && launchAgentLeafId === leafId
    const title = tabWideFallbackSafe
      ? applyPlainShellDisambiguation(
          { ...terminal, title: leafTitle ?? terminal.title ?? 'Terminal' },
          inputs.generatedTitlesEnabled,
          disambiguatedTitle,
          leafTitle ?? terminal.title ?? 'Terminal'
        )
      : (leafTitle ?? 'Terminal')
    const agentStatusTitle = leafTitle ?? (tabWideFallbackSafe ? terminal.title : '') ?? ''
    const launchAgent = nativeChatLaunchAgentForLeaf({
      launchAgent: terminal.launchAgent,
      launchAgentLeafId,
      leafId,
      leafIds
    })
    const launchDraft = paneKey ? inputs.launchDraftByPaneKey.get(paneKey) : undefined
    const publishedLaunchDraft =
      launchDraft && launchDraft.agent === launchAgent && launchDraft.text.trim()
        ? launchDraft
        : null
    return {
      type: 'terminal' as const,
      id: mobileTerminalSurfaceId(terminal.id, leafId),
      title,
      // Why every surface: the name is tab-wide, and a paired desktop reads its active surface.
      customTitle: terminal.customTitle?.trim() || null,
      ...(tabWideFallbackSafe && terminal.quickCommandLabel?.trim()
        ? { quickCommandLabel: terminal.quickCommandLabel.trim() }
        : {}),
      // This window's title sync owns the tab's session name; null tells paired desktops it has none.
      ...(tabWideFallbackSafe
        ? {
            aiVaultTitle: terminal.aiVaultTitle?.title.trim() ? terminal.aiVaultTitle : null,
            resolvesSessionTitle: true as const
          }
        : {}),
      ...(tabWideFallbackSafe && inputs.generatedTitlesEnabled && terminal.generatedTitle?.trim()
        ? { generatedTitle: terminal.generatedTitle.trim() }
        : {}),
      parentTabId: terminal.id,
      leafId,
      ptyId,
      ...(terminal.startupCwd ? { startupCwd: terminal.startupCwd } : {}),
      ...(inputs.terminalTheme ? { terminalTheme: inputs.terminalTheme } : {}),
      statusSuppressionTitle: agentStatusTitle,
      ...(launchAgent ? { launchAgent } : {}),
      ...(publishedLaunchDraft
        ? {
            launchDraft: publishedLaunchDraft.text,
            launchDraftCreatedAt: publishedLaunchDraft.createdAt
          }
        : {}),
      parentLayout,
      ...(viewMode ? { viewMode } : {}),
      isActive: isDesktopTabActive && leafId === activeLeafId
    }
  })
}
