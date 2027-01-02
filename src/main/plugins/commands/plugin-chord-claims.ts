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
import { hasModifier } from '#shared/keybindings/parser'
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

function findClaimablePluginCommand(
  input: TextShortcutInput,
  keybindings: KeybindingOverrides | undefined,
  matchOptions: KeybindingMatchOptions,
  includeWorkspaceCommands: boolean
): PluginCommandRegistration | undefined {
  return chordSource
    .commands()
    .find(
      (candidate) =>
        (includeWorkspaceCommands || !isWorkspaceScopedPluginContext(candidate.context)) &&
        pluginCommandMatchesChord(candidate, input, process.platform, keybindings, matchOptions) &&
        chordSource.isRunnable(candidate.pluginKey)
    )
}

function sendClaimedPluginCommand(
  command: PluginCommandRegistration,
  input: TextShortcutInput,
  isAutoRepeat: boolean,
  target: Pick<WebContents, 'send'> | null
): void {
  // A held key runs the command once; its repeats are swallowed.
  if (isAutoRepeat) {
    return
  }
  const { pluginKey, id, context, handler } = command
  target?.send('ui:browserPageTabShortcut', {
    ...replayableShortcut(input),
    pluginCommand: { pluginKey, id, context, handler }
  } satisfies BrowserPageTabShortcut)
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
  // The renderer decides workspace eligibility for raw keys that a fallback would otherwise take.
  const includeWorkspaceCommands =
    isPunctuationIndexJump(action, input, process.platform) ||
    (action.type === 'zoom' &&
      action.direction === 'in' &&
      !hasDirectZoomInBinding(input, process.platform, keybindings))
  // Why: Force Reload must not need the renderer.
  if (action.type === 'forceReload' || textInputOwnsComposition(input)) {
    return false
  }
  const command = findClaimablePluginCommand(
    input,
    keybindings,
    matchOptions,
    includeWorkspaceCommands
  )
  if (!command) {
    return false
  }
  sendClaimedPluginCommand(command, input, isAutoRepeat, target)
  return true
}

/** Cheap guard so plain typing/repeats never pay for page-chord or renderer lookups. */
export function canGuestChordClaimPlugin(input: TextShortcutInput): boolean {
  return (
    chordSource.commands().length > 0 &&
    (hasModifier(input, 'control') ||
      hasModifier(input, 'meta') ||
      hasModifier(input, 'alt') ||
      input.doubleTapModifier !== undefined) &&
    !nativeChatPromptClaimsShortcut(input, process.platform, undefined, false)
  )
}

/** Hands a plugin-only modifier chord from a focused guest back to the renderer; returns whether it did. */
export function claimGuestChordForPlugin(args: {
  input: TextShortcutInput
  keybindings: KeybindingOverrides | undefined
  matchOptions: KeybindingMatchOptions
  includeWorkspaceCommands: boolean
  isAutoRepeat: boolean
  target: Pick<WebContents, 'send'> | null
}): boolean {
  const { input, keybindings, matchOptions, includeWorkspaceCommands, isAutoRepeat, target } = args
  if (!canGuestChordClaimPlugin(input)) {
    return false
  }
  const command = findClaimablePluginCommand(
    input,
    keybindings,
    matchOptions,
    includeWorkspaceCommands
  )
  if (!command) {
    return false
  }
  sendClaimedPluginCommand(command, input, isAutoRepeat, target)
  return true
}
