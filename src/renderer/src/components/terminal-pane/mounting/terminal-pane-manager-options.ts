import type { IDisposable } from '@xterm/xterm'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { PaneManagerOptions } from '@/lib/pane-manager/pane-manager-types'
import {
  noteBotThreadPaneActivation,
  withBotThreadPaneHover
} from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { useAppStore } from '@/store/index'
import { readLiveRuntimePaneTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import { resolveTerminalLigaturesEnabled } from '../../../../../shared/terminal/appearance/terminal-ligatures'
import { resolveTerminalFontWeights } from '../../../../../shared/terminal/appearance/terminal-fonts'
import { normalizeTerminalLineHeight } from '../../../../../shared/terminal/appearance/terminal-line-height-settings'
import { normalizeDesktopTerminalScrollbackRows } from '../../../../../shared/terminal/replay/terminal-scrollback-policy'
import { normalizeTerminalTuiMouseWheelMultiplier } from '@/lib/pane-manager/terminal-input/pane-terminal-tui-wheel-reports'
import {
  normalizeTerminalFastScrollSensitivity,
  normalizeTerminalScrollSensitivity,
  resolveTerminalCursorInactiveStyle,
  resolveTerminalBoldBrightColors,
  resolveTerminalScrollOnUserInput
} from '@/lib/pane-manager/pane-terminal-options'
import { buildFontFamily } from '../../../../../shared/styles/monospace-font-family'
import { pluginFontFamilyWhenLoaded } from '@/store/plugins/appearance/plugin-fonts'
import {
  resolveAppearanceMinimumContrastRatio,
  resolveEffectiveTerminalAppearance,
  terminalSettingsUnderForcedColors
} from '@/lib/terminal/appearance/terminal-theme'
import { windowBackdropActive } from '@/app-shell/appearance/window-backdrop'
import { composeActiveTerminalTheme } from '../appearance/terminal-appearance'
import { buildWindowsPtyCompatibilityOptions } from '@/lib/pane-manager/terminal-protocol/windows-pty-compatibility'
import { buildTerminalKeyboardProtocolOptions } from '@/lib/pane-manager/terminal-protocol/terminal-keyboard-protocol'
import { resolvePaneKeyboardProtocolAgent } from '../input/keyboard/terminal-keyboard-protocol-pane-agent'
import { UNRESOLVED_OWNER_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'
import { acquireWebviewsDragPassthrough } from '../../browser-pane/host-guest/drag/webview-drag-passthrough'
import { handleTerminalWebLinkClick } from '../links/http/terminal-web-link-click'
import { createTerminalPaneCreatedHandler } from './terminal-pane-created-handler'
import { createTerminalPaneClosedHandler } from './terminal-pane-closed-handler'
import { formatTerminalUrlTooltip } from '../links/terminal-url-tooltip'
import {
  reportActiveRendererPtyForPane,
  syncPaneOutputCadences
} from '../pty-transport/renderer-active-pty'
import {
  hasPendingPaneStart,
  resolveTerminalLayoutActiveLeafId
} from '../layout/ownership/terminal-layout-active-leaf'
import type { TerminalPaneManagerOptionsContext } from './terminal-pane-mount-context'
import { resolveTerminalInlineImagesEnabled } from '../../../../../shared/terminal/images/terminal-inline-images-settings'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { layoutOwnerPaneGestures } from '../layout/ownership/terminal-pane-layout-owner-gestures'

export function createTerminalPaneManagerOptions(
  context: TerminalPaneManagerOptionsContext
): PaneManagerOptions {
  const { deps, ptyDeps } = context
  const {
    tabId,
    worktreeId,
    settingsRef,
    managerRef,
    paneTransportsRef,
    panePtyBindingsRef,
    isVisibleRef,
    requestOpenLinksInAppPreference,
    resolveExternalPaneDropTarget,
    onExternalPaneDrop
  } = deps
  return {
    onPaneCreated: createTerminalPaneCreatedHandler(context),
    onPaneClosed: createTerminalPaneClosedHandler(context),
    withHoverFocus: withBotThreadPaneHover,
    onPaneActivation: (leafId, interaction, changed) =>
      noteBotThreadPaneActivation(tabId, leafId, interaction, changed),
    onActivePaneChange: (pane, interaction) => {
      const state = useAppStore.getState()
      const layout = state.terminalLayoutsByTabId[tabId]
      const ptyIdsByLeafId = layout?.ptyIdsByLeafId ?? {}
      if (
        Object.keys(ptyIdsByLeafId).length > 0 &&
        !ptyIdsByLeafId[pane.leafId] &&
        !hasPendingPaneStart(state.terminalPaneStartsByPaneKey, tabId, pane.leafId)
      ) {
        const fallbackLeafId = resolveTerminalLayoutActiveLeafId({
          root: layout?.root,
          activeLeafId: pane.leafId,
          ptyIdsByLeafId
        })
        const fallbackPaneId = fallbackLeafId
          ? (managerRef.current?.getNumericIdForLeaf(fallbackLeafId) ?? null)
          : null
        if (fallbackPaneId != null && fallbackPaneId !== pane.id) {
          managerRef.current?.setActivePane(fallbackPaneId, { focus: true, interaction })
          return
        }
      }
      scheduleRuntimeGraphSync()
      context.syncPaneLayoutRevision()
      if (context.shouldPersistLayout()) {
        context.deps.persistLayoutSnapshot()
      }
      reportActiveRendererPtyForPane(paneTransportsRef.current, pane.id)
      syncPaneOutputCadences(panePtyBindingsRef.current)
      const focusedBinding = panePtyBindingsRef.current.get(pane.id) as
        | (IDisposable & { sampleForegroundAgentOnFocus?: () => void })
        | undefined
      focusedBinding?.sampleForegroundAgentOnFocus?.()
      const paneTitle = readLiveRuntimePaneTitle(
        useAppStore.getState().runtimePaneTitlesByTabId,
        tabId,
        pane.id
      )
      if (paneTitle) {
        context.deps.updateTabTitle(tabId, paneTitle)
      }
    },
    onLayoutChanged: () => {
      scheduleRuntimeGraphSync()
      context.deps.syncExpandedLayout()
      context.syncCanExpandState()
      context.syncPaneCount()
      context.syncPaneLayoutRevision()
      context.queueResizeAll(false)
      if (context.shouldPersistLayout()) {
        context.deps.persistLayoutSnapshot()
      }
    },
    onPaneDragActiveChange: (active) => {
      if (active) {
        context.releaseWebviewDragPassthrough.current?.()
        context.releaseWebviewDragPassthrough.current = acquireWebviewsDragPassthrough()
        return
      }
      context.releaseWebviewDragPassthrough.current?.()
      context.releaseWebviewDragPassthrough.current = null
    },
    resolveExternalPaneDropTarget,
    onExternalPaneDrop,
    ...(ORCA_LAYOUT_OWNER_IS_MAIN
      ? layoutOwnerPaneGestures({
          worktreeId,
          tabId,
          managerRef,
          shouldPersistLayout: context.shouldPersistLayout
        })
      : {}),
    terminalLigaturesEnabled: () =>
      resolveTerminalLigaturesEnabled(
        settingsRef.current?.terminalLigatures,
        settingsRef.current?.terminalFontFamily
      ),
    terminalInlineImagesEnabled: () =>
      resolveTerminalInlineImagesEnabled(settingsRef.current?.terminalInlineImages),
    terminalOptions: (paneId) => {
      const currentSettings = settingsRef.current
      const appearance = currentSettings
        ? resolveEffectiveTerminalAppearance(
            currentSettings,
            context.refs.systemPrefersDarkRef.current
          )
        : null
      const effectiveSettings =
        currentSettings && appearance
          ? terminalSettingsUnderForcedColors(currentSettings, appearance)
          : currentSettings
      const theme =
        effectiveSettings && appearance
          ? composeActiveTerminalTheme(appearance.theme, effectiveSettings)
          : null
      const backdropActive = Boolean(
        appearance && !appearance.forcedColors && windowBackdropActive()
      )
      const xtermTheme =
        backdropActive && effectiveSettings && appearance
          ? composeActiveTerminalTheme(appearance.theme, {
              ...effectiveSettings,
              terminalBackgroundOpacity: 0
            })
          : theme
      const minimumContrastRatio =
        effectiveSettings && appearance
          ? resolveAppearanceMinimumContrastRatio(
              appearance,
              theme?.background,
              effectiveSettings.terminalMinimumContrastRatio
            )
          : undefined
      const allowTransparency = effectiveSettings
        ? backdropActive ||
          (effectiveSettings.terminalBackgroundOpacity !== undefined &&
            effectiveSettings.terminalBackgroundOpacity < 1)
        : undefined
      const terminalFontWeights = resolveTerminalFontWeights(
        effectiveSettings?.terminalFontWeight,
        effectiveSettings?.terminalFontWeightBold
      )
      const cursorStyle = effectiveSettings?.terminalCursorStyle ?? 'block'
      const storeState = useAppStore.getState()
      const currentTab = storeState.tabsByWorktree[worktreeId]?.find(
        (candidate) => candidate.id === tabId
      )
      const platformInfo = window.api.platform?.get?.()
      const knownTuiAgent = resolvePaneKeyboardProtocolAgent(
        ptyDeps.startup,
        currentTab?.launchAgent
      )
      const owner = panePtyBindingsRef.current.get(paneId)?.getOwnerContext?.()
      const ptyBackendContext = {
        userAgent: navigator.userAgent,
        osRelease: platformInfo?.osRelease,
        connectionId: owner?.connectionId,
        cwd: context.startupCwd,
        shellOverride: currentTab?.shellOverride,
        executionHostId: owner?.executionHostId ?? UNRESOLVED_OWNER_HOST_ID,
        tuiAgent: knownTuiAgent
      }
      return {
        ...buildWindowsPtyCompatibilityOptions(ptyBackendContext),
        ...buildTerminalKeyboardProtocolOptions(ptyBackendContext),
        ...(xtermTheme ? { theme: xtermTheme } : {}),
        ...(minimumContrastRatio !== undefined ? { minimumContrastRatio } : {}),
        ...(allowTransparency !== undefined ? { allowTransparency } : {}),
        fontSize: effectiveSettings?.terminalFontSize ?? 14,
        fontFamily: buildFontFamily(
          pluginFontFamilyWhenLoaded(effectiveSettings?.terminalFontFamily ?? '')
        ),
        fontWeight: terminalFontWeights.fontWeight,
        fontWeightBold: terminalFontWeights.fontWeightBold,
        scrollback: normalizeDesktopTerminalScrollbackRows(
          effectiveSettings?.terminalScrollbackRows
        ),
        cursorStyle,
        cursorInactiveStyle: resolveTerminalCursorInactiveStyle(cursorStyle),
        cursorBlink: effectiveSettings?.terminalCursorBlink ?? true,
        scrollSensitivity: normalizeTerminalScrollSensitivity(
          effectiveSettings?.terminalScrollSensitivity
        ),
        fastScrollSensitivity: normalizeTerminalFastScrollSensitivity(
          effectiveSettings?.terminalFastScrollSensitivity
        ),
        scrollOnUserInput: resolveTerminalScrollOnUserInput(
          effectiveSettings?.terminalScrollOnUserInput
        ),
        drawBoldTextInBrightColors: resolveTerminalBoldBrightColors(
          effectiveSettings?.terminalBoldBrightColors
        ),
        macOptionIsMeta: context.deps.effectiveMacOptionAsAltRef.current === 'true',
        lineHeight: normalizeTerminalLineHeight(effectiveSettings?.terminalLineHeight),
        wordSeparator: effectiveSettings?.terminalWordSeparator
      }
    },
    terminalTuiScrollSensitivity: () =>
      normalizeTerminalTuiMouseWheelMultiplier(settingsRef.current?.terminalTuiScrollSensitivity),
    onLinkClick: (paneId, event, url) => {
      const activePane = managerRef.current?.getPanes().find((candidate) => candidate.id === paneId)
      handleTerminalWebLinkClick(url, event, {
        ...context.linkDeps,
        terminal: activePane?.terminal ?? null,
        startupCwd: activePane ? context.getPaneLinkCwd(paneId) : context.startupCwd,
        runtimeEnvironmentId: activePane
          ? (context.linkDeps.getRuntimeEnvironmentIdForPane?.(paneId) ?? null)
          : null,
        sourceOwner: activePane ? context.getHttpLinkSourceOwnerForPane(paneId) : { kind: 'local' },
        requestOpenLinksInAppPreference,
        linkActionContext: context.getLinkActionContext(paneId),
        getActionDestinations: (linkUrl) => context.getHttpLinkActionDestinations(paneId, linkUrl)
      })
    },
    linkOpenHint: context.getUrlOpenLinkHint,
    formatLinkTooltip: (paneId, url, hint) =>
      formatTerminalUrlTooltip(url, hint, context.getHttpLinkSourceOwnerForPane(paneId)),
    initialRenderingSuspended: !isVisibleRef.current,
    // Reopening the floating panel must rebuild silently corrupted glyph atlases.
    retainHiddenWebgl: worktreeId !== FLOATING_TERMINAL_WORKTREE_ID,
    terminalGpuAcceleration: settingsRef.current?.terminalGpuAcceleration ?? 'auto',
    debugLabel: `tab:${tabId}/wt:${worktreeId}`
  }
}
