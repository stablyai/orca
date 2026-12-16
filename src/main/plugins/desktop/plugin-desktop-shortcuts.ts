import { onPluginRemoved } from '../installation/plugin-removal-events'
import { KEYBINDING_DEFINITIONS } from '../../../shared/keybindings/definitions'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { globalShortcut, Menu, dialog, type BrowserWindow } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  findKeybindingActionsForBinding,
  formatKeybinding
} from '../../../shared/keybindings/formatting'
import { getKeybindingConflictIdentity } from '../../../shared/keybindings/matching-key'
import type { PluginService } from '../plugin-service'
import { writePluginFileAtomically } from '../installation/plugin-atomic-file-write'
import { translateMain } from '../../i18n/main-i18n'

const scopes = [...new Set(KEYBINDING_DEFINITIONS.map((definition) => definition.scope))]
const chords = ['P', 'S', 'D', 'R', 'T', 'I', 'O', 'X'].map((letter) => `Ctrl+Alt+Shift+${letter}`)
const savedBinding = lazyZodSchema(() =>
  z.strictObject({
    key: z.string(),
    command: z.string(),
    root: z.string(),
    chord: z.string().refine((value) => chords.includes(value))
  })
)
type Binding = z.infer<typeof savedBinding>
const sameCommand = (a: Binding, b: Binding): boolean => a.key === b.key && a.command === b.command

export class PluginDesktopShortcuts {
  private readonly registered = new Map<string, Binding>()
  private saved: Binding[] = []
  private readonly path: string
  private disposed = false
  private saving = false
  private readonly stopRemoval: () => void
  private readonly ready: Promise<void>

  constructor(
    private readonly service: PluginService,
    private readonly run: (key: string, command: string) => void
  ) {
    this.path = join(service.options.userDataPath, 'plugin-desktop-shortcuts.json')
    this.stopRemoval = onPluginRemoved((key) => {
      void this.ready
        .then(async () => {
          if (this.disposed || !this.saved.some((binding) => binding.key === key)) {
            return
          }
          this.saved = this.saved.filter((binding) => binding.key !== key)
          this.refresh()
          await this.persist()
        })
        .catch(() => console.warn('[plugins] could not remove system shortcut'))
    })
    this.ready = readFile(this.path, 'utf8')
      .then((text) => {
        this.saved = z.array(savedBinding).max(chords.length).parse(JSON.parse(text))
        this.refresh()
      })
      .catch(() => {})
  }

  private writes = Promise.resolve()
  private persist(): Promise<void> {
    const data = JSON.stringify(this.saved)
    const next = this.writes.then(() => writePluginFileAtomically(this.path, data, { mode: 0o600 }))
    this.writes = next.catch(() => {})
    return next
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

  private eligible(binding: Binding): boolean {
    const plugin = this.service.findApprovedPlugin(binding.key, true)
    return (
      plugin?.rootDir === binding.root &&
      plugin.manifest.capabilities.some((c) => c.kind === 'desktop:shortcut') &&
      plugin.manifest.contributes.commands.some(
        (c) => c.id === binding.command && !c.action && !c.replaces && c.when !== 'workspace'
      )
    )
  }

  refresh(): void {
    const desired = this.disposed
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

  async menu(window: BrowserWindow, key: string, command: string): Promise<void> {
    await this.ready
    const plugin = this.service.findApprovedPlugin(key)
    if (this.disposed || !plugin || window.isDestroyed() || !window.isFocused()) {
      return
    }
    const target = { key, command, root: plugin.rootDir, chord: '' }
    const current = this.saved.find((binding) => sameCommand(binding, target))
    const assign = async (chord: string): Promise<void> => {
      if (this.saving || this.disposed || !this.eligible(target)) {
        return
      }
      this.saving = true
      const previous = this.saved
      try {
        this.saved = previous.filter((item) => !sameCommand(item, target))
        if (chord) {
          if (this.saved.some((item) => item.chord === chord && this.eligible(item))) {
            throw new Error('conflict')
          }
          this.saved = this.saved.filter((item) => item.chord !== chord)
          this.saved.push({ ...target, chord })
        }
        this.refresh()
        if (chord && this.registered.get(chord) !== this.saved.at(-1)) {
          throw new Error('conflict')
        }
        await this.persist()
      } catch {
        this.saved = previous
        this.refresh()
        if (!window.isDestroyed()) {
          await dialog.showMessageBox(window, {
            type: 'warning',
            message: translateMain(
              'plugins.desktop.conflict',
              'Could not save this system shortcut. Check for conflicts or choose another key.'
            )
          })
        }
      } finally {
        this.saving = false
      }
    }
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: `${plugin.manifest.name} · ${key}`, enabled: false },
      {
        label: translateMain('plugins.desktop.run', 'Run once on this Mac'),
        click: () => this.run(key, command)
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
          click: () => void assign(chord)
        })
      }
    }
    Menu.buildFromTemplate(items).popup({ window })
  }

  dispose(): void {
    this.stopRemoval()
    this.disposed = true
    this.refresh()
  }
}
