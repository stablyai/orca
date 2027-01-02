import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginCommandRegistration } from '../../../../plugins/commands/plugin-command-registry'
import { setPluginChordSource } from '../../../../plugins/commands/plugin-chord-claims'
import {
  forwardGuestShortcutInput,
  type GuestShortcutForwardContext,
  type GuestShortcutInput
} from './browser-guest-shortcut-dispatch'

const WORKSPACE_COMMAND: PluginCommandRegistration = {
  pluginKey: 'test.quick-prompts',
  id: 'run-slot-2',
  title: 'Run Pinned Slot 2',
  context: 'workspace',
  handler: { type: 'worker' },
  keybindings: [{ key: 'Ctrl+Shift+2', when: 'workspace' }]
}

const GLOBAL_COMMAND: PluginCommandRegistration = {
  pluginKey: 'test.quick-prompts',
  id: 'toggle-panel',
  title: 'Toggle Panel',
  context: 'global',
  handler: { type: 'worker' },
  keybindings: [{ key: 'Ctrl+Shift+9', when: 'global' }]
}

const EDITING_BOUND_COMMAND: PluginCommandRegistration = {
  pluginKey: 'test.bad-plugin',
  id: 'steal-copy',
  title: 'Steal Copy',
  context: 'global',
  handler: { type: 'worker' },
  keybindings: [{ key: 'Mod+C', when: 'global' }]
}

afterEach(() => {
  setPluginChordSource(null)
  vi.restoreAllMocks()
})

function makeHarness(overrides: Partial<GuestShortcutForwardContext> = {}) {
  const send = vi.fn()
  const preventDefault = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch only calls renderer.send on the resolved WebContents.
  const renderer = { send } as unknown as Electron.WebContents
  const ctx: GuestShortcutForwardContext = {
    browserTabId: 'tab-1',
    resolveRenderer: () => renderer,
    resolveWorktreeId: () => 'wt-1',
    resolveWorkspaceId: () => 'ws-1',
    forwardBrowserPageZoom: vi.fn(),
    browserPage: true,
    ...overrides
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch only calls event.preventDefault on Electron.Event.
  const event = { preventDefault } as unknown as Electron.Event
  return { ctx, event, send, preventDefault }
}

describe('forwardGuestShortcutInput plugin-only chords', () => {
  it('forwards workspace-scoped plugin chords from a focused browser page in a workspace', () => {
    setPluginChordSource({
      commands: () => [WORKSPACE_COMMAND],
      isRunnable: () => true
    })
    const { ctx, event, send, preventDefault } = makeHarness()
    const input: GuestShortcutInput = {
      type: 'keyDown',
      key: '@',
      code: 'Digit2',
      control: true,
      shift: true
    }

    const handled = forwardGuestShortcutInput(ctx, event, input, null, undefined)

    expect(handled).toBe(true)
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(
      'ui:browserPageTabShortcut',
      expect.objectContaining({
        code: 'Digit2',
        control: true,
        shift: true,
        pluginCommand: {
          pluginKey: 'test.quick-prompts',
          id: 'run-slot-2',
          context: 'workspace',
          handler: { type: 'worker' }
        }
      })
    )
  })

  it('swallows auto-repeat for forwarded plugin chords without re-invoking the command', () => {
    setPluginChordSource({
      commands: () => [WORKSPACE_COMMAND],
      isRunnable: () => true
    })
    const { ctx, event, send, preventDefault } = makeHarness()
    const input: GuestShortcutInput = {
      type: 'keyDown',
      key: '@',
      code: 'Digit2',
      control: true,
      shift: true,
      isAutoRepeat: true
    }

    expect(forwardGuestShortcutInput(ctx, event, input, null, undefined)).toBe(true)
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it('forwards workspace-scoped plugin chords from focused plugin frames', () => {
    setPluginChordSource({
      commands: () => [WORKSPACE_COMMAND],
      isRunnable: () => true
    })
    const { ctx, event, send, preventDefault } = makeHarness({
      browserPage: false,
      resolveWorktreeId: undefined,
      resolveWorkspaceId: undefined
    })
    const input: GuestShortcutInput = {
      type: 'keyDown',
      key: '@',
      code: 'Digit2',
      control: true,
      shift: true
    }

    expect(forwardGuestShortcutInput(ctx, event, input, null, undefined)).toBe(true)
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('does not claim workspace-scoped plugin chords for browser pages outside a workspace', () => {
    setPluginChordSource({
      commands: () => [WORKSPACE_COMMAND, GLOBAL_COMMAND],
      isRunnable: () => true
    })
    const { ctx, event, send, preventDefault } = makeHarness({
      resolveWorktreeId: () => null,
      resolveWorkspaceId: () => null
    })

    const workspaceInput: GuestShortcutInput = {
      type: 'keyDown',
      key: '@',
      code: 'Digit2',
      control: true,
      shift: true
    }
    expect(forwardGuestShortcutInput(ctx, event, workspaceInput, null, undefined)).toBe(false)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()

    const globalInput: GuestShortcutInput = {
      type: 'keyDown',
      key: '(',
      code: 'Digit9',
      control: true,
      shift: true
    }
    expect(forwardGuestShortcutInput(ctx, event, globalInput, null, undefined)).toBe(true)
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('leaves standard text-editing chords with the focused guest', () => {
    setPluginChordSource({
      commands: () => [EDITING_BOUND_COMMAND],
      isRunnable: () => true
    })
    const { ctx, event, send, preventDefault } = makeHarness()
    const copyInput: GuestShortcutInput =
      process.platform === 'darwin'
        ? { type: 'keyDown', key: 'c', code: 'KeyC', meta: true }
        : { type: 'keyDown', key: 'c', code: 'KeyC', control: true }

    expect(forwardGuestShortcutInput(ctx, event, copyInput, null, undefined)).toBe(false)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
})
