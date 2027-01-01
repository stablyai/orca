import { describe, expect, it, vi } from 'vitest'
import {
  NativeChatAppshotController,
  type NativeChatAppshotDeps
} from './native-chat-appshot-controller'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')

function setup(overrides: Partial<NativeChatAppshotDeps> = {}) {
  const shortcuts = new Map<string, () => void>()
  const deps: NativeChatAppshotDeps = {
    supported: () => true,
    register: vi.fn((accelerator: string, run: () => void) => {
      shortcuts.set(accelerator, run)
      return true
    }),
    unregister: vi.fn((accelerator: string) => void shortcuts.delete(accelerator)),
    pick: vi.fn(async () => ({ kind: 'image', png: PNG, width: 10, height: 10 })),
    hasRecipient: () => true,
    send: vi.fn(() => true),
    notifyNoChat: vi.fn(),
    ...overrides
  }
  return { deps, shortcuts, controller: new NativeChatAppshotController(deps) }
}

describe('NativeChatAppshotController', () => {
  it('registers only when enabled and supported, and follows shortcut changes', () => {
    const { controller, shortcuts } = setup()
    controller.apply({})
    expect(shortcuts.size).toBe(0)
    controller.apply({ nativeChatAppshotEnabled: true })
    expect([...shortcuts.keys()]).toEqual(['Control+Alt+Command+A'])
    controller.apply({
      nativeChatAppshotEnabled: true,
      nativeChatAppshotShortcut: 'Command+Shift+9'
    })
    expect([...shortcuts.keys()]).toEqual(['Command+Shift+9'])
    controller.apply({ nativeChatAppshotEnabled: false })
    expect(shortcuts.size).toBe(0)

    const unsupported = setup({ supported: () => false })
    unsupported.controller.apply({ nativeChatAppshotEnabled: true })
    expect(unsupported.shortcuts.size).toBe(0)
  })

  it('never captures without the registered shortcut', async () => {
    const { controller, deps } = setup()
    await controller.trigger()
    expect(deps.pick).not.toHaveBeenCalled()
  })

  it('sends the picked window image to the chat', async () => {
    const { controller, deps } = setup()
    controller.apply({ nativeChatAppshotEnabled: true })
    await controller.trigger()
    expect(deps.send).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'image', width: 10, height: 10 })
    )
  })

  it('sends nothing when the person cancels, and ignores a second press while picking', async () => {
    let finish: (value: unknown) => void = () => {}
    const { controller, deps } = setup({
      pick: vi.fn(() => new Promise((resolve) => (finish = resolve)))
    })
    controller.apply({ nativeChatAppshotEnabled: true })
    const first = controller.trigger()
    await controller.trigger()
    expect(deps.pick).toHaveBeenCalledTimes(1)
    finish({ kind: 'cancelled' })
    await first
    expect(deps.send).not.toHaveBeenCalled()
  })

  it('captures nothing without a chat window, and says so when it closes during the pick', async () => {
    const none = setup({ hasRecipient: () => false })
    none.controller.apply({ nativeChatAppshotEnabled: true })
    await none.controller.trigger()
    expect(none.deps.pick).not.toHaveBeenCalled()
    expect(none.deps.notifyNoChat).toHaveBeenCalledTimes(1)

    const closed = setup({ send: vi.fn(() => false) })
    closed.controller.apply({ nativeChatAppshotEnabled: true })
    await closed.controller.trigger()
    expect(closed.deps.notifyNoChat).toHaveBeenCalledTimes(1)

    const failed = setup({
      send: vi.fn(() => false),
      pick: vi.fn(() => Promise.reject(new Error('helper failed')))
    })
    failed.controller.apply({ nativeChatAppshotEnabled: true })
    await failed.controller.trigger()
    expect(failed.deps.notifyNoChat).toHaveBeenCalledTimes(1)
  })

  it.each<[string, (controller: NativeChatAppshotController) => void]>([
    ['lock or suspend', (controller) => controller.cancel()],
    ['disabling Appshot', (controller) => controller.apply({ nativeChatAppshotEnabled: false })],
    ['quit', (controller) => controller.dispose()]
  ])('drops a result that arrives after %s closed the picker', async (_name, close) => {
    let finish: (value: unknown) => void = () => {}
    const { controller, deps } = setup({
      pick: vi.fn(() => new Promise((resolve) => (finish = resolve)))
    })
    controller.apply({ nativeChatAppshotEnabled: true })
    const run = controller.trigger()
    close(controller)
    finish({ kind: 'image', png: PNG, width: 1, height: 1 })
    await run
    expect(deps.send).not.toHaveBeenCalled()
  })

  it('opens no second picker until a cancelled one has closed', async () => {
    const finish: ((value: unknown) => void)[] = []
    const { controller, deps } = setup({
      pick: vi.fn(() => new Promise((resolve) => finish.push(resolve)))
    })
    controller.apply({ nativeChatAppshotEnabled: true })
    const first = controller.trigger()
    controller.cancel()
    await controller.trigger()
    expect(deps.pick).toHaveBeenCalledTimes(1)
    finish[0]({ kind: 'cancelled' })
    await first
    const second = controller.trigger()
    expect(deps.pick).toHaveBeenCalledTimes(2)
    finish[1]({ kind: 'cancelled' })
    await second
  })

  it.each([
    ['permission_denied', 'permissions'],
    ['computer_use_disabled', 'team'],
    ['unsupported_capability', 'helper']
  ])('reports %s as %s', async (code, reason) => {
    const { controller, deps } = setup({
      pick: vi.fn(async () => {
        throw Object.assign(new Error(code), { code })
      })
    })
    controller.apply({ nativeChatAppshotEnabled: true })
    await controller.trigger()
    expect(deps.send).toHaveBeenCalledWith({ kind: 'unavailable', reason })
  })
})
