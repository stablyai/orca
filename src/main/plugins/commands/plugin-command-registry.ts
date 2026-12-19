import { resolvePluginKeybinding } from '../../../shared/plugins/contributions/plugin-keybinding-platform'
import {
  isPluginCommandAliasActionId,
  pluginCommandKeybindingActionId,
  type PluginCommandAliasActionId
} from '../../../shared/plugins/contributions/plugin-command-actions'
import { getKeybindingConflictIdentity } from '../../../shared/keybindings/matching-key'
import { isFloatingWorkspaceKeybindingActionId } from '../../../shared/settings/floating-workspace-cohort'
import type { KeybindingOverrides } from '../../../shared/keybindings/types'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import type { PluginCommandContribution } from '../../../shared/plugins/contributions/plugin-command-contribution'
import type { PluginKeybindingContribution } from '../../../shared/plugins/contributions/plugin-content-pack-contributions'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'

export type PluginCommandKeybinding = {
  key: string
  when: 'global' | 'workspace'
}

export type PluginCommandRegistration = {
  pluginKey: string
  id: string
  title: string
  context: 'global' | 'workspace'
  handler: { type: 'built-in'; action: PluginCommandAliasActionId } | { type: 'worker' }
  keybindings: PluginCommandKeybinding[]
  /** The built-in action this worker command runs in place of. */
  replaces?: PluginCommandAliasActionId
}

type CommandOwner = {
  pluginKey: string
  key: string
}

export class PluginCommandRegistry {
  private active: PluginCommandRegistration[] = []
  private readonly previews = new Map<string, PluginCommandRegistration[]>()
  private readonly errors = new Map<string, string>()

  list(): readonly PluginCommandRegistration[] {
    return this.active
  }

  preview(pluginKey: string): readonly PluginCommandRegistration[] {
    return this.previews.get(pluginKey) ?? []
  }

  error(pluginKey: string): string | null {
    return this.errors.get(pluginKey) ?? null
  }

  reconcile(
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean,
    overrides: KeybindingOverrides = {},
    platform: NodeJS.Platform = process.platform,
    floatingWorkspaceShortcutsActive = false,
    workspaceBoardAvailable = true
  ): void {
    const candidates = discovered.filter(
      (plugin): plugin is ValidDiscoveredPlugin =>
        !isInvalidDiscoveredPlugin(plugin) && plugin.manifest.contributes.commands.length > 0
    )
    const registrations = candidates.map((plugin) => ({
      pluginKey: plugin.pluginKey,
      approved: isApproved(plugin),
      commands: registrationsForManifest(plugin.pluginKey, plugin.manifest, platform)
    }))

    this.previews.clear()
    this.errors.clear()
    for (const plugin of registrations) {
      this.previews.set(plugin.pluginKey, plugin.commands)
    }

    const approved = registrations
      .filter((plugin) => plugin.approved)
      .map((plugin) => ({
        ...plugin,
        // Inert aliases run nothing, so they own no chord and cannot conflict a plugin out.
        commands: plugin.commands.filter(
          (command) =>
            !isInactiveFloatingWorkspaceAlias(command, floatingWorkspaceShortcutsActive) &&
            !isUnavailableBoardAlias(command, workspaceBoardAvailable)
        )
      }))
    const chordOwners = new Map<string, CommandOwner[]>()
    for (const plugin of approved) {
      for (const command of plugin.commands) {
        for (const keybinding of effectiveCommandKeybindings(command, overrides)) {
          const identity = getKeybindingConflictIdentity(keybinding.key, platform)
          const owners = chordOwners.get(identity) ?? []
          owners.push({
            pluginKey: plugin.pluginKey,
            key: keybinding.key
          })
          chordOwners.set(identity, owners)
        }
      }
    }

    const conflicted = new Set<string>()
    for (const owners of chordOwners.values()) {
      // Global/worktree are the only contexts, so all owners of the same chord overlap.
      if (owners.length < 2) {
        continue
      }
      for (const owner of owners) {
        conflicted.add(owner.pluginKey)
        this.errors.set(
          owner.pluginKey,
          `plugin keybinding ${owner.key} conflicts with another plugin`
        )
      }
    }

    this.active = approved
      .filter((plugin) => !conflicted.has(plugin.pluginKey))
      .flatMap((plugin) => plugin.commands)
  }
}

function isInactiveFloatingWorkspaceAlias(
  command: PluginCommandRegistration,
  floatingWorkspaceShortcutsActive: boolean
): boolean {
  return (
    !floatingWorkspaceShortcutsActive &&
    command.handler.type === 'built-in' &&
    isFloatingWorkspaceKeybindingActionId(command.handler.action)
  )
}

function isUnavailableBoardAlias(
  command: PluginCommandRegistration,
  workspaceBoardAvailable: boolean
): boolean {
  return (
    !workspaceBoardAvailable &&
    command.handler.type === 'built-in' &&
    command.handler.action === 'workspace.openBoard'
  )
}

function effectiveCommandKeybindings(
  command: PluginCommandRegistration,
  overrides: KeybindingOverrides
): PluginCommandKeybinding[] {
  const override = overrides[pluginCommandKeybindingActionId(command.pluginKey, command.id)]
  if (!Array.isArray(override)) {
    return command.keybindings
  }
  return override.map((key) => ({ key, when: command.context }))
}

function registrationsForManifest(
  pluginKey: string,
  manifest: PluginManifest,
  platform: NodeJS.Platform
): PluginCommandRegistration[] {
  const bindingsByCommand = new Map<string, PluginKeybindingContribution[]>()
  for (const binding of manifest.contributes.keybindings) {
    const commandId = binding.command
    const bindings = bindingsByCommand.get(commandId)
    if (bindings) {
      bindings.push(binding)
    } else {
      bindingsByCommand.set(commandId, [binding])
    }
  }
  return manifest.contributes.commands.map((command) => ({
    pluginKey,
    id: command.id,
    title: command.title,
    context: command.when ?? 'global',
    handler:
      command.action === undefined
        ? { type: 'worker' as const }
        : { type: 'built-in' as const, action: command.action as PluginCommandAliasActionId },
    keybindings: keybindingsForCommand(command, bindingsByCommand.get(command.id) ?? [], platform),
    ...(command.replaces !== undefined && isPluginCommandAliasActionId(command.replaces)
      ? { replaces: command.replaces }
      : {})
  }))
}

function keybindingsForCommand(
  command: PluginCommandContribution,
  keybindings: readonly PluginKeybindingContribution[],
  platform: NodeJS.Platform
): PluginCommandKeybinding[] {
  return keybindings.map((keybinding) => ({
    key: resolvePluginKeybinding(keybinding, platform),
    when: keybinding.when ?? command.when ?? 'global'
  }))
}
