import type { WebContents } from 'electron'
import { replayableShortcut } from '../../../shared/browser/guest-lifecycle/browser-page-command-target'
import {
  textInputOwnsComposition,
  type TextShortcutInput
} from '../../../shared/keybindings/text-input-shortcut-policy'
import type { KeybindingMatchOptions, KeybindingOverrides } from '../../../shared/keybindings/types'
import {
  isPunctuationIndexJump,
  type WindowShortcutAction
} from '../../../shared/keybindings/window-shortcut-policy'
import { pluginCommandMatchesChord } from '../../../shared/plugins/contributions/plugin-command-chord-match'
import { isWorkspaceScopedPluginContext } from '../../../shared/plugins/contributions/plugin-command-contribution'
import { isPluginErrored, type PluginHealth } from '../activation/plugin-activation-policy'
import type { PluginCommandRegistration } from './plugin-command-registry'

let readCommands: () => readonly PluginCommandRegistration[] = () => []

export function setPluginChordCommands(read: () => readonly PluginCommandRegistration[]): void {
  readCommands = read
}

/** Why: the renderer runs no command of an errored plugin (isLivePlugin), so main must not claim its chords. */
export function livePluginChordCommands(
  commands: readonly PluginCommandRegistration[],
  plugins: PluginHealth
): PluginCommandRegistration[] {
  return commands.filter(({ pluginKey }) => !isPluginErrored(plugins, pluginKey))
}

/** Hands a key a live plugin binds back to the renderer in place of Orca's action; returns whether it did. */
export function claimChordForPlugin(args: {
  action: WindowShortcutAction
  input: TextShortcutInput
  keybindings: KeybindingOverrides | undefined
  matchOptions: KeybindingMatchOptions
  isAutoRepeat: boolean
  target: Pick<WebContents, 'send'> | null
}): boolean {
  const { action, input, keybindings, matchOptions, isAutoRepeat, target } = args
  // Why: main does not know the active workspace, so only global commands are sure to run; on a punctuation key any plugin chord outranks the index jump.
  const includeWorkspaceCommands = isPunctuationIndexJump(action, input, process.platform)
  // Why: Force Reload must not need the renderer.
  if (
    action.type === 'forceReload' ||
    textInputOwnsComposition(input) ||
    !readCommands().some(
      (command) =>
        (includeWorkspaceCommands || !isWorkspaceScopedPluginContext(command.context)) &&
        pluginCommandMatchesChord(command, input, process.platform, keybindings, matchOptions)
    )
  ) {
    return false
  }
  // A held key runs the command once; its repeats are swallowed.
  if (!isAutoRepeat) {
    target?.send('ui:browserPageTabShortcut', replayableShortcut(input))
  }
  return true
}
