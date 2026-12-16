import { dirname } from 'node:path'
import { KEYBINDING_DEFINITIONS } from '../../../shared/keybindings/definitions'
import { globalShortcut, Menu, dialog, type BrowserWindow } from 'electron'
import {
  findKeybindingActionsForBinding,
  formatKeybinding
} from '../../../shared/keybindings/formatting'
import { getKeybindingConflictIdentity } from '../../../shared/keybindings/matching-key'
import type { PluginService } from '../plugin-service'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'
import { getUserPluginsDir, type ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { serializePluginMutation } from '../installation/plugin-mutation-queue'
import {
  chords,
  ensureShortcutInstallationId,
  readDesktopShortcuts,
  writeDesktopShortcuts,
  type DesktopShortcut as Binding
} from './plugin-desktop-shortcut-storage'
import { translateMain } from '../../i18n/main-i18n'

const scopes = [...new Set(KEYBINDING_DEFINITIONS.map((definition) => definition.scope))]
type Target = Omit<Binding, 'installationId' | 'chord'>
const shortcutRoot = (plugin: ValidDiscoveredPlugin): string =>
  plugin.isDev ? plugin.rootDir : dirname(plugin.rootDir)
const sameCommand = (a: Target, b: Target): boolean => a.key === b.key && a.command === b.command
const sameTarget = (a: Target, b: Target): boolean =>
  sameCommand(a, b) && a.root === b.root && a.dev === b.dev

export class PluginDesktopShortcuts {
  private readonly registered = new Map<string, Binding>()
  private saved?: Binding[]
  private readonly pluginsDir: string
  private readonly removals = new Map<string, number>()
  private disposed = false
  private pending?: Binding
  private mutations: Promise<void>

  constructor(
    private readonly service: PluginService,
    private readonly run: (key: string, command: string) => void
  ) {
    const { userDataPath } = service.options
    this.pluginsDir = getUserPluginsDir(userDataPath)
    this.mutations = serializePluginMutation(this.pluginsDir, async () => {
      this.saved = await readDesktopShortcuts(userDataPath)
      this.refresh()
    }).catch(() => console.warn('[plugins] could not load system shortcuts'))
  }

  forget(key: string): void {
    this.removals.set(key, (this.removals.get(key) ?? 0) + 1)
    this.saved = this.saved?.filter((binding) => binding.key !== key)
    this.refresh()
  }

  private conflicts(chord: string): boolean {
    const overrides = this.service.options.getKeybindings?.()
    const identity = getKeybindingConflictIdentity(chord, process.platform)
    return (
      findKeybindingActionsForBinding(chord, process.platform, overrides, scopes).length > 0 ||
      this.service.contentPacks.commands
        .list()
        .some((command) =>
          command.keybindings.some(
            (binding) => getKeybindingConflictIdentity(binding.key, process.platform) === identity
          )
        )
    )
  }

  private eligible(binding: Target): boolean {
    const plugin = this.service.findApprovedPlugin(binding.key, true)
    return (
      !!plugin &&
      plugin.isDev === !!binding.dev &&
      shortcutRoot(plugin) === binding.root &&
      plugin.manifest.capabilities.some((c) => c.kind === 'desktop:shortcut') &&
      plugin.manifest.contributes.commands.some(
        (c) => c.id === binding.command && !c.action && !c.replaces && c.when !== 'workspace'
      )
    )
  }

  refresh(): void {
    const desired =
      this.disposed || !this.saved
        ? []
        : this.saved.filter((b) => this.eligible(b) && !this.conflicts(b.chord))
    for (const [chord, binding] of this.registered) {
      if (!desired.includes(binding)) {
        globalShortcut.unregister(chord)
        this.registered.delete(chord)
      }
    }
    for (const binding of desired) {
      const { chord, key, command } = binding
      if (this.registered.has(chord) || globalShortcut.isRegistered(chord)) {
        continue
      }
      if (
        globalShortcut.register(chord, () => {
          if (
            this.registered.get(chord) === binding &&
            this.pending !== binding &&
            this.eligible(binding) &&
            !this.conflicts(chord)
          ) {
            this.run(key, command)
          }
        })
      ) {
        this.registered.set(chord, binding)
      }
    }
  }

  async menu(
    window: BrowserWindow,
    key: string,
    command: string,
    local: () => Promise<boolean>
  ): Promise<void> {
    const generation = this.removals.get(key)
    await this.mutations
    if (!(await local())) {
      return
    }
    const plugin = this.service.findApprovedPlugin(key)
    if (this.disposed || !plugin || window.isDestroyed() || !window.isFocused()) {
      return
    }
    const revision = pluginApprovedRevision(plugin)
    const authorized = async (): Promise<boolean> => {
      if (!(await local()) || this.disposed || window.isDestroyed() || !window.isFocused()) {
        return false
      }
      const live = this.service.findApprovedPlugin(key)
      return (
        generation === this.removals.get(key) && !!live && pluginApprovedRevision(live) === revision
      )
    }
    const target: Target = {
      key,
      command,
      root: shortcutRoot(plugin),
      ...(plugin.isDev && { dev: true })
    }
    const current = this.saved?.find((binding) => sameTarget(binding, target))
    const assign = async (chord: string): Promise<void> => {
      const previous = this.saved
      try {
        const saved = await readDesktopShortcuts(this.service.options.userDataPath)
        if (!(await authorized()) || !this.eligible(target)) {
          return
        }
        let next = saved
          .filter((item) => !sameCommand(item, target))
          .map((item) => {
            const active = this.registered.get(item.chord)
            return active &&
              active.installationId === item.installationId &&
              sameTarget(active, item)
              ? active
              : item
          })
        if (chord) {
          if (next.some((item) => item.chord === chord && this.eligible(item))) {
            throw new Error('conflict')
          }
          next = next.filter((item) => item.chord !== chord)
          const installationId = await ensureShortcutInstallationId(
            this.service.options.userDataPath,
            key
          )
          if (!(await authorized()) || !this.eligible(target)) {
            return
          }
          this.pending = { ...target, chord, installationId }
          next.push(this.pending)
        }
        this.saved = next
        this.refresh()
        if (chord && this.registered.get(chord) !== this.pending) {
          throw new Error('conflict')
        }
        await writeDesktopShortcuts(this.service.options.userDataPath, this.saved)
      } catch {
        this.saved = previous
        this.refresh()
        if (!window.isDestroyed()) {
          void dialog.showMessageBox(window, {
            type: 'warning',
            message: translateMain(
              'plugins.desktop.conflict',
              'Could not save this system shortcut. Check for conflicts or choose another key.'
            )
          })
        }
      } finally {
        this.pending = undefined
      }
    }
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: `${plugin.manifest.name} · ${key}`, enabled: false },
      {
        label: translateMain('plugins.desktop.run', 'Run once on this Mac'),
        click: () => {
          void authorized().then((allowed) => {
            if (allowed) {
              this.run(key, command)
            }
          })
        }
      }
    ]
    if (this.eligible(target)) {
      items.push(
        { type: 'separator' },
        { label: translateMain('plugins.desktop.assign', 'System shortcut'), enabled: false }
      )
      if (current && this.registered.get(current.chord) !== current) {
        items.push({
          label: translateMain('plugins.desktop.unavailable', 'Saved shortcut unavailable'),
          enabled: false
        })
      }
      for (const chord of ['', ...chords]) {
        items.push({
          type: 'checkbox',
          checked: (current?.chord ?? '') === chord,
          label: chord
            ? formatKeybinding(chord, process.platform).join('')
            : translateMain('plugins.desktop.off', 'Off'),
          click: () => {
            this.mutations = serializePluginMutation(this.pluginsDir, () => assign(chord)).catch(
              () => console.warn('[plugins] could not update system shortcut')
            )
          }
        })
      }
    }
    Menu.buildFromTemplate(items).popup({ window })
  }

  dispose(): void {
    this.disposed = true
    this.refresh()
  }
}
