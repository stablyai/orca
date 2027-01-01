import { useRunnablePluginCommands } from '@/lib/plugins/commands/plugin-command-board-alias'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { matchesRecentTabSwitcherChord } from '#shared/keybindings/window-shortcut-policy'
import {
  globalShortcutTargetYields,
  findPluginCommandForKeybinding
} from '@/lib/plugins/commands/plugin-command-keybindings'
import { getKeybindingContext } from '../../../terminal/workbench/terminal-workspace-model'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '#shared/keybindings/modifier-double-tap-detector'
import { useAppStore } from '../../../../store/index'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { TerminalLayoutSnapshot } from '#shared/workspace-layout/terminal-tab-types'
import { resolveNativeChatTabAgentEvidence } from '../../../tab-bar/session-actions/native-chat-tab-agent-evidence'
import { canToggleNativeChat } from '#shared/native-chat/native-chat-availability'
import { isNativeChatTranscriptLocalReadable } from '#shared/native-chat/transcript/messages/native-chat-transcript-readability'
import { maskDisabledAgentOverrides } from '#shared/keybindings/keybinding-feature-gates'
import { readAgentLaunchPreferencesForWorktree } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { matchesNativeChatToggleShortcut } from '@/lib/keyboard/native-chat-shortcut'
import { isViewOnlyBotPageOpen } from '@/lib/view-only-bot-page'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { resolveKeyboardWorkspaceId } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import {
  isNativeChatTabWideFallbackSafe,
  resolveNativeChatActiveLayoutLeafId
} from '@/lib/agent-session/tab-identity/native-chat-leaf-routing'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'

function resolveNativeChatToggleShortcutDetectedAgent({
  terminalTabId,
  terminalLayout,
  agentStatusByPaneKey
}: {
  terminalTabId: string
  terminalLayout?: TerminalLayoutSnapshot | null
  agentStatusByPaneKey: ReadonlyMap<string, { agentType?: AgentType }>
}): AgentType | null {
  const activeLeafId = resolveNativeChatActiveLayoutLeafId(terminalLayout)
  if (activeLeafId) {
    return agentStatusByPaneKey.get(`${terminalTabId}:${activeLeafId}`)?.agentType ?? null
  }
  if (!isNativeChatTabWideFallbackSafe(terminalLayout)) {
    return null
  }
  return (
    Array.from(agentStatusByPaneKey.entries()).find(([paneKey]) =>
      paneKey.startsWith(`${terminalTabId}:`)
    )?.[1].agentType ?? null
  )
}

/** Toggle supported agent-terminal views only on the key event’s originating workspace surface. */
export function useNativeChatToggleShortcut(worktreeId: string, isWorktreeActive: boolean): void {
  const pluginCommands = useRunnablePluginCommands()
  const pluginCommandsRef = useRef(pluginCommands)
  useLayoutEffect(() => {
    pluginCommandsRef.current = pluginCommands
  }, [pluginCommands])
  useEffect(() => {
    if (!isWorktreeActive) {
      return
    }
    const platform = getShortcutPlatform()
    const detector = new ModifierDoubleTapDetector()
    const attemptToggle = (
      e: KeyboardEvent,
      input: Parameters<typeof globalShortcutTargetYields>[0]
    ): void => {
      const state = useAppStore.getState()
      // Only a candidate toggle needs the workspace host's disabled agents.
      const assigned = Object.hasOwn(state.keybindings, 'terminal.toggleNativeChat')
      if (
        !matchesNativeChatToggleShortcut(input, platform, assigned ? state.keybindings : undefined)
      ) {
        return
      }
      const keybindings = maskDisabledAgentOverrides(
        state.keybindings,
        readAgentLaunchPreferencesForWorktree(state, worktreeId).disabledTuiAgents
      )
      if (!assigned && !matchesNativeChatToggleShortcut(input, platform, keybindings)) {
        return
      }
      // Why: a modal owns the keyboard; toggling would switch the tab hidden behind it.
      if (isModalBackdropShown()) {
        return
      }
      const context = getKeybindingContext(e.target)
      const options = { context, terminalShortcutPolicy: state.settings?.terminalShortcutPolicy }
      if (
        matchesRecentTabSwitcherChord(input, platform, keybindings, options) ||
        (!input.isComposing &&
          input.key !== 'Process' &&
          !globalShortcutTargetYields(input, platform, keybindings, options) &&
          findPluginCommandForKeybinding(
            pluginCommandsRef.current,
            input,
            platform,
            keybindings,
            Boolean(state.activeWorktreeId),
            options
          ))
      ) {
        return
      }
      // Main and floating surfaces can coexist; only the key’s originating surface may act.
      const shownWorktreeId = isViewOnlyBotPageOpen() ? null : state.activeWorktreeId
      if (resolveKeyboardWorkspaceId(e.target, shownWorktreeId) !== worktreeId) {
        return
      }
      const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
      const group = (state.groupsByWorktree[worktreeId] ?? []).find((g) => g.id === activeGroupId)
      if (!group?.activeTabId) {
        return
      }
      const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
        (candidate) => candidate.id === group.activeTabId
      )
      if (!tab || tab.contentType !== 'terminal') {
        return
      }
      const terminalTab = (state.tabsByWorktree[worktreeId] ?? []).find(
        (candidate) => candidate.id === tab.entityId
      )
      // Resolve the actual supported agent from backing terminal-tab pane keys, matching the menu/header gate.
      const terminalLayout = state.terminalLayoutsByTabId[tab.entityId]
      const tabWideFallbackSafe = isNativeChatTabWideFallbackSafe(terminalLayout)
      const detectedAgent = resolveNativeChatToggleShortcutDetectedAgent({
        terminalTabId: tab.entityId,
        terminalLayout,
        agentStatusByPaneKey: state.agentStatusByPaneKey
      })
      const titleFallbackAgent =
        tabWideFallbackSafe && terminalTab
          ? resolveNativeChatTabAgentEvidence(terminalTab, tab)
          : null
      if (
        !canToggleNativeChat({
          contentType: 'terminal',
          launchAgent: detectedAgent || !tabWideFallbackSafe ? null : terminalTab?.launchAgent,
          detectedAgent,
          resolvedAgent: detectedAgent ? null : titleFallbackAgent,
          nativeChatTranscriptIsLocalReadable: isNativeChatTranscriptLocalReadable(
            getConnectionIdFromState(state, worktreeId)
          ),
          isChatViewMode: tab.viewMode === 'chat'
        })
      ) {
        return
      }
      state.toggleTabViewMode(tab.id)
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    const onInput = (e: KeyboardEvent): void => {
      if (
        e.defaultPrevented ||
        e.repeat ||
        (e.target instanceof Element && e.target.closest('[data-shortcut-recorder-active]'))
      ) {
        detector.reset()
        return
      }
      const detected = detector.process(
        toModifierDoubleTapEvent({
          type: e.type === 'keyup' ? 'keyUp' : 'keyDown',
          key: e.key,
          code: e.code,
          meta: e.metaKey,
          control: e.ctrlKey,
          alt: e.altKey,
          shift: e.shiftKey,
          isAutoRepeat: e.repeat
        }),
        Date.now()
      )
      if (e.type === 'keydown') {
        attemptToggle(
          e,
          detected
            ? {
                doubleTapModifier: detected.modifier,
                target: e.target,
                isComposing: e.isComposing,
                altGraph: e.getModifierState('AltGraph')
              }
            : e
        )
      }
    }
    const reset = (): void => detector.reset()
    addAppKeyListener('keydown', onInput)
    addAppKeyListener('keyup', onInput)
    window.addEventListener('blur', reset)
    window.addEventListener('focusin', reset)
    return () => {
      removeAppKeyListener('keydown', onInput)
      removeAppKeyListener('keyup', onInput)
      window.removeEventListener('blur', reset)
      window.removeEventListener('focusin', reset)
    }
  }, [worktreeId, isWorktreeActive])
}
