import { afterEach, describe, expect, it, vi } from 'vitest'
import { installBrowserAppBadgeGuard } from './browser-app-badge-guard'

function installSerialized(): void {
  // Proves contextBridge.executeInMainWorld self-containedness (no outer closure references).
  const run = new Function(`return (${installBrowserAppBadgeGuard.toString()})()`)
  run()
}

describe('installBrowserAppBadgeGuard', () => {
  const root = globalThis as { Navigator?: unknown; navigator?: unknown }
  const origNavigatorCtor = Object.getOwnPropertyDescriptor(root, 'Navigator')
  const origNavigator = Object.getOwnPropertyDescriptor(root, 'navigator')

  afterEach(() => {
    if (origNavigatorCtor) {
      Object.defineProperty(root, 'Navigator', origNavigatorCtor)
    } else {
      Reflect.deleteProperty(root, 'Navigator')
    }
    if (origNavigator) {
      Object.defineProperty(root, 'navigator', origNavigator)
    } else {
      Reflect.deleteProperty(root, 'navigator')
    }
  })

  it('replaces Navigator.prototype badging methods with resolved no-ops and preserves descriptors', async () => {
    const nativeSet = vi.fn(() => Promise.resolve(undefined))
    const nativeClear = vi.fn(() => Promise.resolve(undefined))
    class FakeNavigator {}
    Object.defineProperty(FakeNavigator.prototype, 'setAppBadge', {
      configurable: true,
      enumerable: true,
      writable: true,
      value: nativeSet
    })
    Object.defineProperty(FakeNavigator.prototype, 'clearAppBadge', {
      configurable: true,
      enumerable: true,
      writable: true,
      value: nativeClear
    })
    const fakeNav = Object.create(FakeNavigator.prototype) as {
      setAppBadge: (contents?: number) => Promise<undefined>
      clearAppBadge: () => Promise<undefined>
    }
    Object.defineProperty(root, 'Navigator', {
      configurable: true,
      writable: true,
      value: FakeNavigator
    })
    Object.defineProperty(root, 'navigator', {
      configurable: true,
      writable: true,
      value: fakeNav
    })

    installSerialized()

    await expect(fakeNav.setAppBadge(6)).resolves.toBeUndefined()
    await expect(fakeNav.setAppBadge()).resolves.toBeUndefined()
    await expect(fakeNav.clearAppBadge()).resolves.toBeUndefined()
    expect(nativeSet).not.toHaveBeenCalled()
    expect(nativeClear).not.toHaveBeenCalled()

    expect(Object.getOwnPropertyDescriptor(FakeNavigator.prototype, 'setAppBadge')).toMatchObject({
      configurable: true,
      enumerable: true,
      writable: true
    })
    expect(Object.getOwnPropertyDescriptor(FakeNavigator.prototype, 'clearAppBadge')).toMatchObject(
      {
        configurable: true,
        enumerable: true,
        writable: true
      }
    )
    expect(Object.hasOwn(fakeNav, 'setAppBadge')).toBe(false)
    expect(Object.hasOwn(fakeNav, 'clearAppBadge')).toBe(false)
  })

  it('falls back to the navigator instance when Navigator.prototype descriptors are non-configurable', async () => {
    const nativeSet = vi.fn(() => Promise.resolve(undefined))
    const nativeClear = vi.fn(() => Promise.resolve(undefined))
    class FakeNavigator {}
    Object.defineProperty(FakeNavigator.prototype, 'setAppBadge', {
      configurable: false,
      enumerable: true,
      writable: false,
      value: nativeSet
    })
    Object.defineProperty(FakeNavigator.prototype, 'clearAppBadge', {
      configurable: false,
      enumerable: true,
      writable: false,
      value: nativeClear
    })
    const fakeNav = Object.create(FakeNavigator.prototype) as {
      setAppBadge: (contents?: number) => Promise<undefined>
      clearAppBadge: () => Promise<undefined>
    }
    Object.defineProperty(root, 'Navigator', {
      configurable: true,
      writable: true,
      value: FakeNavigator
    })
    Object.defineProperty(root, 'navigator', {
      configurable: true,
      writable: true,
      value: fakeNav
    })

    installSerialized()

    await expect(fakeNav.setAppBadge(6)).resolves.toBeUndefined()
    await expect(fakeNav.clearAppBadge()).resolves.toBeUndefined()
    expect(nativeSet).not.toHaveBeenCalled()
    expect(nativeClear).not.toHaveBeenCalled()
  })

  it('does not advertise badging methods when the platform does not expose them', () => {
    class FakeNavigator {}
    const fakeNav = Object.create(FakeNavigator.prototype) as Record<string, unknown>
    Object.defineProperty(root, 'Navigator', {
      configurable: true,
      writable: true,
      value: FakeNavigator
    })
    Object.defineProperty(root, 'navigator', {
      configurable: true,
      writable: true,
      value: fakeNav
    })

    installSerialized()

    expect('setAppBadge' in fakeNav).toBe(false)
    expect('clearAppBadge' in fakeNav).toBe(false)
  })
})
