import type { WebContents } from 'electron'
import {
  replayableShortcut,
  type BrowserPageTabShortcut
} from '#shared/browser/guest-lifecycle/browser-page-command-target'
import {
  nativeChatPromptClaimsShortcut,
  textInputOwnsComposition,
  type TextShortcutInput
} from '#shared/keybindings/text-input-shortcut-policy'
import { hasDirectZoomInBinding } from '#shared/keybindings/matching'
import type { KeybindingMatchOptions, KeybindingOverrides } from '#shared/keybindings/types'
import {
  isPunctuationIndexJump,
  type WindowShortcutAction
} from '#shared/keybindings/window-shortcut-policy'
import { pluginCommandMatchesChord } from '#shared/plugins/contributions/plugin-command-chord-match'
import { isWorkspaceScopedPluginContext } from '#shared/plugins/contributions/plugin-command-contribution'
import { isPluginErrored } from '../activation/plugin-activation-policy'
import type { PluginService } from '../plugin-service'
import type { PluginCommandRegistration } from './plugin-command-registry'

type PluginChordSource = {
  commands: () => readonly PluginCommandRegistration[]
  /** Read per match: the command list trails a disable, removal or crash until the next reconcile. */
  isRunnable: (pluginKey: string) => boolean
}

const NO_PLUGIN_CHORDS: PluginChordSource = { commands: () => [], isRunnable: () => false }

let chordSource = NO_PLUGIN_CHORDS

export function setPluginChordSource(source: PluginChordSource | null): void {
  chordSource = source ?? NO_PLUGIN_CHORDS
}

export function pluginServiceChordSource(
  readService: () => Pick<
    PluginService,
    'contentPacks' | 'findApprovedPlugin' | 'workerState' | 'activationError'
  > | null
): PluginChordSource {
  return {
    commands: () => readService()?.contentPacks.commands.list() ?? [],
    isRunnable: (pluginKey) => {
      const service = readService()
      // Why a refresh pause still claims: running a command waits for the refresh to settle.
      return (
        service !== null &&
        service.findApprovedPlugin(pluginKey, true) !== null &&
        !isPluginErrored(service, pluginKey)
      )
    }
  }
}

function isBoundToChord(
  command: PluginCommandRegistration,
  input: TextShortcutInput,
  keybindings: KeybindingOverrides | undefined,
  matchOptions: KeybindingMatchOptions
): boolean {
  return (
    pluginCommandMatchesChord(command, input, process.platform, keybindings, matchOptions) &&
    chordSource.isRunnable(command.pluginKey)
  )
}

/** Whether a live plugin binds a key that neither types nor edits text. */
export function pluginBindsNonEditingChord(
  input: TextShortcutInput,
  keybindings: KeybindingOverrides | undefined,
  hasActiveWorkspace: () => boolean
): boolean {
  if (nativeChatPromptClaimsShortcut(input, process.platform)) {
    return false
  }
  let activeWorkspace: boolean | undefined
  const workspaceIsActive = (): boolean => {
    if (activeWorkspace === undefined) {
      activeWorkspace = hasActiveWorkspace()
    }
    return activeWorkspace
  }
  return chordSource
    .commands()
    .some(
      (command) =>
        (!isWorkspaceScopedPluginContext(command.context) || workspaceIsActive()) &&
        isBoundToChord(command, input, keybindings, { context: 'app' })
    )
}

/** Hands a key a live plugin binds back to the renderer in place of Orca's action; returns whether it did. */
export function claimChordForPlugin(args: {
  action: WindowShortcutAction
  input: TextShortcutInput
  keybindings: KeybindingOverrides | undefined
  matchOptions: KeybindingMatchOptions
  isAutoRepeat: boolean
  target: Pick<WebContents, 'send'> | null
  hasActiveWorkspace: boolean
}): boolean {
  const { action, input, keybindings, matchOptions, isAutoRepeat, target, hasActiveWorkspace } =
    args
  // Workspace commands only outrank raw fallback keys when this window has an active workspace.
  const includeWorkspaceCommands =
    hasActiveWorkspace &&
    (isPunctuationIndexJump(action, input, process.platform) ||
      (action.type === 'zoom' &&
        action.direction === 'in' &&
        !hasDirectZoomInBinding(input, process.platform, keybindings)))
  // Why: Force Reload must not need the renderer.
  if (action.type === 'forceReload' || textInputOwnsComposition(input)) {
    return false
  }
  const command = chordSource
    .commands()
    .find(
      (candidate) =>
        (includeWorkspaceCommands || !isWorkspaceScopedPluginContext(candidate.context)) &&
        isBoundToChord(candidate, input, keybindings, matchOptions)
    )
  if (!command) {
    return false
  }
  // A held key runs the command once; its repeats are swallowed.
  if (!isAutoRepeat) {
    const { pluginKey, id, context, handler } = command
    target?.send('ui:browserPageTabShortcut', {
      ...replayableShortcut(input),
      pluginCommand: { pluginKey, id, context, handler }
    } satisfies BrowserPageTabShortcut)
  }
  return true
}
