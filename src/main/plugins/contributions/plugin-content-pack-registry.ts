import { readCurrentPluginProvenance } from '../installation/plugin-install-provenance'
import type { PluginLockEntry } from '#shared/plugins/installation/plugin-install-lockfile'
import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import {
  getUserPluginsDir,
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import { PluginLanguagePackRegistry } from './plugin-language-pack-registry'
import { PluginIconThemeRegistry } from './plugin-icon-theme-registry'
import { PluginSyntaxRegistry } from './plugin-syntax-registry'
import {
  createPluginTerminalThemeRegistry,
  createPluginThemeRegistry
} from './plugin-theme-registries'
import { PluginVmRecipeRegistry } from './plugin-vm-recipe-registry'
import { PluginCommandRegistry } from '../commands/plugin-command-registry'
import { settleAllOrThrowFirst } from '../../../shared/concurrency/map-with-concurrency'
import { verifyDeclarativePluginContent } from '../artifacts/plugin-declarative-content-integrity'
import type { KeybindingOverrides } from '../../../shared/keybindings/types'
import { errorMessage } from '../../../shared/errors/error-message'
import { PluginLinkRouteRegistry } from './plugin-link-route-registry'
import type { PluginAppearanceService } from '../appearance/plugin-appearance-service'
import type { PluginServiceOptions } from '../plugin-service-options'

type ContentFamily = {
  reconcile: (
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean
  ) => Promise<void>
  error: (pluginKey: string) => string | null
}

export class PluginContentPackRegistry {
  readonly languagePacks: PluginLanguagePackRegistry
  readonly themes: ReturnType<typeof createPluginThemeRegistry>
  readonly terminalThemes: ReturnType<typeof createPluginTerminalThemeRegistry>
  readonly iconThemes: PluginIconThemeRegistry
  readonly syntaxes: PluginSyntaxRegistry
  readonly vmRecipes: PluginVmRecipeRegistry
  readonly commands: PluginCommandRegistry
  readonly linkRoutes: PluginLinkRouteRegistry
  private readonly activationErrors = new Map<string, string>()

  constructor(
    contentVerifier: PluginContentVerifier,
    /** No caller predicate may readmit revoked contributions. */
    private readonly isKilled: (pluginKey: string) => boolean,
    private readonly appearance?: PluginAppearanceService | null,
    /** Read per reconcile: inert floating aliases own no chord while it is false. */
    private readonly floatingWorkspaceShortcutsActive: () => boolean = () => false,
    /** Read per reconcile: board aliases own no chord on a profile without the board. */
    private readonly workspaceBoardAvailable: () => boolean = () => true,
    provenance?: (pluginKey: string) => Promise<PluginLockEntry | null>
  ) {
    this.languagePacks = new PluginLanguagePackRegistry(contentVerifier, provenance)
    this.themes = createPluginThemeRegistry(contentVerifier, appearance?.overlayAppThemes)
    this.terminalThemes = createPluginTerminalThemeRegistry(
      contentVerifier,
      appearance?.overlayTerminalThemes
    )
    this.iconThemes = new PluginIconThemeRegistry(contentVerifier)
    this.syntaxes = new PluginSyntaxRegistry(contentVerifier)
    this.vmRecipes = new PluginVmRecipeRegistry()
    this.commands = new PluginCommandRegistry()
    this.linkRoutes = new PluginLinkRouteRegistry()
  }

  async reconcile(
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean,
    keybindings: KeybindingOverrides = {}
  ): Promise<void> {
    // Why: every rollback pass of one reconcile must see the same English source outcome.
    this.languagePacks.beginReconcile()
    try {
      await this.reconcilePasses(discovered, isApproved, keybindings)
    } finally {
      this.languagePacks.endReconcile()
    }
  }

  private async reconcilePasses(
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean,
    keybindings: KeybindingOverrides
  ): Promise<void> {
    const floatingWorkspaceShortcutsActive = this.floatingWorkspaceShortcutsActive()
    const workspaceBoardAvailable = this.workspaceBoardAvailable()
    this.appearance?.reconcile(discovered)
    const approvedKeys = new Set(
      discovered
        .filter((plugin): plugin is ValidDiscoveredPlugin => !isInvalidDiscoveredPlugin(plugin))
        .filter((plugin) => isApproved(plugin) && !this.isKilled(plugin.pluginKey))
        .map((plugin) => plugin.pluginKey)
    )
    const excluded = new Set<string>()
    this.activationErrors.clear()

    await Promise.all(
      discovered.map(async (plugin) => {
        if (
          isInvalidDiscoveredPlugin(plugin) ||
          !approvedKeys.has(plugin.pluginKey) ||
          plugin.manifest.contributes.vmRecipes.length > 0
        ) {
          return
        }
        try {
          await verifyDeclarativePluginContent(plugin)
        } catch (error) {
          excluded.add(plugin.pluginKey)
          this.activationErrors.set(plugin.pluginKey, errorMessage(error))
        }
      })
    )

    while (true) {
      // Approval predates awaited verification; recheck revocation immediately before publication.
      const approveAtomically = (plugin: ValidDiscoveredPlugin): boolean =>
        approvedKeys.has(plugin.pluginKey) &&
        !excluded.has(plugin.pluginKey) &&
        !this.isKilled(plugin.pluginKey)
      // Why drain: a throwing family must not release the serialized queue while others still write.
      await settleAllOrThrowFirst(
        this.families(keybindings, floatingWorkspaceShortcutsActive, workspaceBoardAvailable).map(
          (family) => family.reconcile(discovered, approveAtomically)
        )
      )
      // Not a family: a route conflict must not exclude the plugin, or a new install could disable
      // an approved plugin's unrelated routes.
      this.linkRoutes.reconcile(discovered, approveAtomically)

      let foundNewError = false
      for (const pluginKey of approvedKeys) {
        const error = this.registryError(pluginKey)
        if (error && !excluded.has(pluginKey)) {
          excluded.add(pluginKey)
          this.activationErrors.set(pluginKey, error)
          foundNewError = true
        }
      }
      if (!foundNewError) {
        break
      }
    }
  }

  error(pluginKey: string): string | null {
    return this.activationErrors.get(pluginKey) ?? this.registryError(pluginKey)
  }

  private registryError(pluginKey: string): string | null {
    for (const family of this.families()) {
      const error = family.error(pluginKey)
      if (error !== null) {
        return error
      }
    }
    return null
  }

  /** Keep contribution errors in this family order. */
  private families(
    keybindings: KeybindingOverrides = {},
    floatingWorkspaceShortcutsActive = false,
    workspaceBoardAvailable = true
  ): readonly ContentFamily[] {
    return [
      this.languagePacks,
      this.themes,
      this.terminalThemes,
      this.iconThemes,
      this.syntaxes,
      this.vmRecipes,
      {
        reconcile: async (discovered, isApproved) =>
          this.commands.reconcile(
            discovered,
            isApproved,
            keybindings,
            process.platform,
            floatingWorkspaceShortcutsActive,
            workspaceBoardAvailable
          ),
        error: (pluginKey) => this.commands.error(pluginKey)
      }
    ]
  }
}

export function createPluginContentPacks(
  contentVerifier: PluginContentVerifier,
  options: PluginServiceOptions
): PluginContentPackRegistry {
  return new PluginContentPackRegistry(
    contentVerifier,
    (key) => Boolean(options.getPluginKillListEntry?.(key)),
    options.appearance,
    () => options.getFloatingWorkspaceShortcutsActive?.() === true,
    // Fail-open like the setting: only a stamped new profile drops board aliases.
    () => options.getWorkspaceBoardAvailable?.() !== false,
    (key) => readCurrentPluginProvenance(getUserPluginsDir(options.userDataPath), key)
  )
}
