import { formatKeybindingList } from '../../../../../shared/keybindings/formatting'
import { getEffectiveKeybindingsForAction } from '../../../../../shared/keybindings/effective'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { parseKeybinding } from '../../../../../shared/keybindings/parser'
import { platformModifiers } from '../../../../../shared/keybindings/matching-key'
import { resolveWindowShortcutAction } from '../../../../../shared/keybindings/window-shortcut-policy'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { selectFloatingWorkspaceShortcutsActive } from '@/store/slices/keybindings/floating-workspace-shortcuts-selector'
import {
  readAgentTabShortcutActions,
  resolveAgentTabShortcutAction
} from '../../terminal/keyboard-shortcuts/terminal-agent-tab-shortcut'
import {
  getUnavailableKeybindingActionIdsForAgents,
  maskUnavailableKeybindingOverrides
} from '../../../../../shared/keybindings/keybinding-feature-gates'
import { readAgentLaunchPreferencesForWorktree } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import type {
  KeybindingActionId,
  KeybindingInput,
  KeybindingOverrides
} from '#shared/keybindings/types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'

export function useAgentMenuShortcutLabels(
  model: NewTabAgentMenuModel | undefined
): Map<TuiAgent, string> | undefined {
  const keybindings = useAppStateValue((s) => s.keybindings)
  const floatingWorkspaceShortcutsActive = useAppStateValue(selectFloatingWorkspaceShortcutsActive)
  const worktreeId = model?.state === 'settled' ? model.pickerContext?.workspace.worktreeId : null
  // Disabled agents belong to the menu's workspace host; stable per gate combination so only gate changes wake this.
  const unavailableActionIds = useAppStateValue((s) =>
    getUnavailableKeybindingActionIdsForAgents(
      s.settings,
      worktreeId
        ? readAgentLaunchPreferencesForWorktree(s, worktreeId).disabledTuiAgents
        : undefined
    )
  )
  return worktreeId
    ? agentMenuShortcutLabels(
        worktreeId,
        keybindings,
        getShortcutPlatform(),
        floatingWorkspaceShortcutsActive,
        unavailableActionIds
      )
    : undefined
}

export function agentMenuShortcutLabels(
  worktreeId: string,
  savedKeybindings: KeybindingOverrides,
  platform: NodeJS.Platform,
  floatingWorkspaceShortcutsActive = false,
  unavailableActionIds: readonly KeybindingActionId[] = []
): Map<TuiAgent, string> {
  // Main unbinds a switched-off feature's saved chords before it claims keys; hint from that same view.
  const keybindings = maskUnavailableKeybindingOverrides(savedKeybindings, unavailableActionIds)
  const actions = readAgentTabShortcutActions(worktreeId, keybindings).map((action) => ({
    ...action
  }))
  const labels = new Map<TuiAgent, string[]>()
  for (const action of actions) {
    const agent = action.agent
    if (!agent) {
      continue
    }
    for (const binding of getEffectiveKeybindingsForAction(
      action.actionId,
      platform,
      keybindings
    )) {
      const parsed = parseKeybinding(binding)
      if (!parsed) {
        continue
      }
      // Numpad chords require their physical code; other keys match their own name.
      const key =
        parsed.key === 'NumpadAdd' ? '+' : parsed.key === 'NumpadSubtract' ? '-' : parsed.key
      const { doubleTapModifier } = parsed
      const primaryModifier = platform === 'darwin' ? 'Cmd' : 'Ctrl'
      const input: KeybindingInput = doubleTapModifier
        ? { doubleTapModifier: doubleTapModifier === 'Mod' ? primaryModifier : doubleTapModifier }
        : { key, code: parsed.key, ...platformModifiers(parsed, platform) }
      // Main claims its window shortcuts before the workspace listener sees the key.
      const opensAgent =
        !resolveWindowShortcutAction(input, platform, keybindings, {
          context: 'app',
          floatingWorkspaceShortcutsActive
        }) &&
        resolveAgentTabShortcutAction(actions, (actionId) =>
          keybindingMatchesAction(actionId, input, platform, keybindings, { context: 'app' })
        )?.agent === agent
      if (opensAgent) {
        const label = formatKeybindingList([binding], platform)
        labels.set(agent, [...new Set([...(labels.get(agent) ?? []), label])])
      }
    }
  }
  return new Map([...labels].map(([agent, chords]) => [agent, chords.join(', ')]))
}
