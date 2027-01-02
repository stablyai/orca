import { describe, expect, it, vi } from 'vitest'
import {
  createGlobalDictationShortcutController,
  toElectronAccelerator
} from './global-dictation-shortcut'

describe('toElectronAccelerator', () => {
  it('converts Mod+E to CommandOrControl+E', () => {
    expect(toElectronAccelerator('Mod+E', 'win32')).toBe('CommandOrControl+E')
    expect(toElectronAccelerator('Mod+E', 'darwin')).toBe('CommandOrControl+E')
  })

  it('normalizes modifier aliases and single-letter keys', () => {
    expect(toElectronAccelerator('Ctrl+Shift+space', 'win32')).toBe('Control+Shift+space')
    expect(toElectronAccelerator('Option+d', 'darwin')).toBe('Alt+D')
    expect(toElectronAccelerator('Cmd+E', 'darwin')).toBe('Command+E')
    expect(toElectronAccelerator('Cmd+E', 'win32')).toBe('Super+E')
    expect(toElectronAccelerator('Meta+E', 'darwin')).toBe('Command+E')
    expect(toElectronAccelerator('Meta+E', 'win32')).toBe('Super+E')
  })

  it('maps canonical key names to Electron accelerator tokens', () => {
    expect(toElectronAccelerator('Mod+ArrowUp', 'win32')).toBe('CommandOrControl+Up')
    expect(toElectronAccelerator('Mod+Comma', 'win32')).toBe('CommandOrControl+,')
    expect(toElectronAccelerator('Mod+NumpadAdd', 'win32')).toBe('CommandOrControl+numadd')
  })

  it('returns null for unsupported, empty, modifier-only, or double-tap bindings', () => {
    expect(toElectronAccelerator('')).toBeNull()
    expect(toElectronAccelerator('   ')).toBeNull()
    expect(toElectronAccelerator('Mod+Shift')).toBeNull()
    expect(toElectronAccelerator('double:Meta')).toBeNull()
    expect(toElectronAccelerator('DoubleTap+Ctrl')).toBeNull()
    expect(toElectronAccelerator('Mod+K Mod+E')).toBeNull()
    expect(toElectronAccelerator('Mod+A+B')).toBeNull()
  })
})

describe('createGlobalDictationShortcutController', () => {
  it('registers when enabled, triggers callback, and unregisters on disable/dispose', () => {
    const callbacks = new Map<string, () => void>()
    const globalShortcut = {
      register: vi.fn((accelerator: string, cb: () => void) => {
        callbacks.set(accelerator, cb)
        return true
      }),
      unregister: vi.fn((accelerator: string) => {
        callbacks.delete(accelerator)
      })
    }
    const onTrigger = vi.fn()

    const controller = createGlobalDictationShortcutController({ globalShortcut, onTrigger })

    expect(controller.sync({ enabled: true, accelerator: 'CommandOrControl+E' })).toBe(true)
    expect(controller.getRegisteredAccelerator()).toBe('CommandOrControl+E')

    callbacks.get('CommandOrControl+E')?.()
    expect(onTrigger).toHaveBeenCalledTimes(1)

    // Updating to a new accelerator unregisters the previous one first.
    expect(controller.sync({ enabled: true, accelerator: 'CommandOrControl+Shift+E' })).toBe(true)
    expect(globalShortcut.unregister).toHaveBeenCalledWith('CommandOrControl+E')
    expect(controller.getRegisteredAccelerator()).toBe('CommandOrControl+Shift+E')

    // Disabling unregisters the active shortcut.
    expect(controller.sync({ enabled: false, accelerator: 'CommandOrControl+Shift+E' })).toBe(false)
    expect(globalShortcut.unregister).toHaveBeenCalledWith('CommandOrControl+Shift+E')
    expect(controller.getRegisteredAccelerator()).toBeNull()

    // Re-register and verify dispose cleans up.
    controller.sync({ enabled: true, accelerator: 'CommandOrControl+E' })
    controller.dispose()
    expect(controller.getRegisteredAccelerator()).toBeNull()
    expect(globalShortcut.unregister).toHaveBeenCalledTimes(3)
  })

  it('handles failed registration without leaving stale state', () => {
    const globalShortcut = {
      register: vi.fn(() => false),
      unregister: vi.fn()
    }
    const controller = createGlobalDictationShortcutController({
      globalShortcut,
      onTrigger: vi.fn()
    })

    expect(controller.sync({ enabled: true, accelerator: 'CommandOrControl+E' })).toBe(false)
    expect(controller.getRegisteredAccelerator()).toBeNull()
  })
})
