import type {
  KeybindingActionId,
  KeybindingOverrides
} from '../../../../../shared/keybindings/types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { useAppStore } from '../../../store/index'
import type { AppState } from '../../../store/types'
import { readDetectedAgentsForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import {
  readAgentLaunchPreferencesForWorktree,
  readAnsweredAgentLaunchPreferencesForWorkspace
} from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import {
  listBoundAgentTabActions,
  resolveDefaultAgentForNewTab,
  resolveDefaultAgentForWorktreeNewTab
} from '@/lib/agent-session/launch/shortcuts/agent-tab-shortcuts'
import { chosenAgentChatUnlearned } from '@/lib/agent-session/launch/inventory/host-chat-program'
import { worktreeLaunchWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'

export type TerminalAgentTabShortcut = {
  actionId: KeybindingActionId | null
  agent: TuiAgent | null
  /** Set when the cached list has no usable agent; settles once the workspace's host answers. */
  pendingAgent?: Promise<TuiAgent | null>
}

export function readAgentTabShortcutActions(
  activeWorktreeId: string,
  keybindings: KeybindingOverrides
) {
  const state = useAppStore.getState()
  const preferences = readAgentLaunchPreferencesForWorktree(state, activeWorktreeId)
  return [
    { actionId: 'tab.newTerminal' as const, agent: null },
    {
      actionId: 'tab.newAgent' as const,
      get agent() {
        return readNewAgentTabDefault(state, activeWorktreeId)
      }
    },
    ...listBoundAgentTabActions(keybindings, preferences.disabledTuiAgents)
  ]
}

/** The agent New Agent opens right now, or null while the workspace's host hasn't answered. */
export function readNewAgentTabDefault(state: AppState, worktreeId: string): TuiAgent | null {
  const workspace = worktreeLaunchWorkspace(worktreeId)
  const preferences = readAnsweredAgentLaunchPreferencesForWorkspace(state, workspace)
  if (!preferences) {
    return null
  }
  const detectedAgentIds = readDetectedAgentsForWorktree(state, worktreeId)
  const agent = resolveDefaultAgentForNewTab({
    ...preferences,
    detectedAgentIds,
    chatIn: { store: state, worktreeId }
  })
  return agent &&
    !chosenAgentChatUnlearned(state, preferences.defaultTuiAgent, detectedAgentIds, workspace)
    ? agent
    : null
}

export function resolveAgentTabShortcutAction(
  actions: ReturnType<typeof readAgentTabShortcutActions>,
  matchShortcut: (actionId: KeybindingActionId) => boolean
) {
  return actions.find(({ actionId }) => matchShortcut(actionId))
}

// Why: a focused text field or editor owns its chords; Monaco binds Mod+Shift+K to delete line on Windows/Linux.
function textFocusOwnsAgentTabShortcut(): boolean {
  const active = document.activeElement
  if (isEditableTarget(active)) {
    return true
  }
  // Monaco's native EditContext focuses a plain div inside the editor instead of a textarea.
  return (
    active instanceof Element && active.closest('.monaco-editor, .native-edit-context') !== null
  )
}

export function resolveTerminalAgentTabShortcut({
  activeWorktreeId,
  keybindings,
  matchShortcut,
  includeTerminal = false,
  respectTextFocus = true
}: {
  activeWorktreeId: string
  keybindings: KeybindingOverrides
  matchShortcut: (actionId: KeybindingActionId) => boolean
  includeTerminal?: boolean
  /** Explicit command selections (landing page rows) still run while a search input has focus. */
  respectTextFocus?: boolean
}): TerminalAgentTabShortcut {
  const textFocusOwnsChord = respectTextFocus && textFocusOwnsAgentTabShortcut()
  const action = resolveAgentTabShortcutAction(
    readAgentTabShortcutActions(activeWorktreeId, keybindings),
    (actionId) =>
      (includeTerminal || actionId !== 'tab.newTerminal') &&
      (actionId === 'tab.newTerminal' || !textFocusOwnsChord) &&
      matchShortcut(actionId)
  )
  if (!action) {
    return { actionId: null, agent: null }
  }
  const { actionId, agent } = action
  return actionId === 'tab.newAgent' && !agent
    ? {
        actionId,
        agent,
        pendingAgent: resolveDefaultAgentForWorktreeNewTab(useAppStore.getState, activeWorktreeId)
      }
    : { actionId, agent }
}
