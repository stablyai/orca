import { beforeEach, describe, expect, it, vi } from 'vitest'

const openUrl = vi.hoisted(() => vi.fn(async () => undefined))
const openSshLoopbackInSystemBrowser = vi.hoisted(() => vi.fn(async () => undefined))
const openServerLoopbackInSystemBrowser = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock('../workspace/workspace-browser-open-failure-toast', () => ({
  showBrowserOpenFailure: vi.fn()
}))
vi.mock('@/lib/workspace-ports/server-port-forward-open', () => ({
  openSshLoopbackInSystemBrowser,
  openServerLoopbackInSystemBrowser
}))

import { openHttpLink, registerHttpLinkStoreAccessor } from './http-link-routing'
import { openRoutedHttpLink } from './http-link-destinations'

describe('system browser background link opening', () => {
  beforeEach(() => {
    openUrl.mockClear()
    openSshLoopbackInSystemBrowser.mockClear()
    openServerLoopbackInSystemBrowser.mockClear()
    registerHttpLinkStoreAccessor(() => ({
      settings: { openLinksInApp: false },
      setActiveWorktree: vi.fn(),
      createBrowserTab: vi.fn(),
      repos: [],
      projects: [],
      worktreesByRepo: {}
    }))
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        api: {
          shell: { openUrl }
        }
      }
    })
  })

  it('omits options when opening a link in the foreground', () => {
    const destination = openHttpLink('https://example.com/a', {
      forceSystemBrowser: true,
      sourceOwner: { kind: 'local' }
    })

    expect(destination).toBe('system-browser')
    expect(openUrl).toHaveBeenCalledWith('https://example.com/a')
  })

  it('passes { background: true } when backgroundSystemBrowser is requested', () => {
    const destination = openHttpLink('https://example.com/b', {
      forceSystemBrowser: true,
      backgroundSystemBrowser: true,
      sourceOwner: { kind: 'local' }
    })

    expect(destination).toBe('system-browser')
    expect(openUrl).toHaveBeenCalledWith('https://example.com/b', { background: true })
  })

  it('forwards backgroundSystemBrowser through openRoutedHttpLink', () => {
    openRoutedHttpLink('https://example.com/c', {
      worktreeId: 'wt-1',
      sourceOwner: { kind: 'local' },
      forceDestination: 'system',
      backgroundSystemBrowser: true
    })

    expect(openUrl).toHaveBeenCalledWith('https://example.com/c', { background: true })
  })

  it('preserves backgroundSystemBrowser across default, modifier, and preference routes without forceDestination', async () => {
    openRoutedHttpLink('https://example.com/default', {
      worktreeId: 'wt-1',
      sourceOwner: { kind: 'local' },
      backgroundSystemBrowser: true
    })
    openRoutedHttpLink('https://example.com/modifier', {
      worktreeId: 'wt-1',
      sourceOwner: { kind: 'local' },
      modifierHeld: true,
      backgroundSystemBrowser: true
    })
    openRoutedHttpLink('https://example.com/pref-system', {
      worktreeId: 'wt-1',
      sourceOwner: { kind: 'local' },
      backgroundSystemBrowser: true,
      requestOpenLinksInAppPreference: () => Promise.resolve(false)
    })
    openRoutedHttpLink('https://example.com/pref-error', {
      worktreeId: 'wt-1',
      sourceOwner: { kind: 'local' },
      backgroundSystemBrowser: true,
      requestOpenLinksInAppPreference: () => Promise.reject(new Error('dismissed'))
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(openUrl).toHaveBeenCalledWith('https://example.com/default', { background: true })
    expect(openUrl).toHaveBeenCalledWith('https://example.com/modifier', { background: true })
    expect(openUrl).toHaveBeenCalledWith('https://example.com/pref-system', { background: true })
    expect(openUrl).toHaveBeenCalledWith('https://example.com/pref-error', { background: true })
  })

  it('preserves { background: true } across SSH and paired-server loopback forwarding', async () => {
    openHttpLink('http://localhost:3000/a', {
      forceSystemBrowser: true,
      backgroundSystemBrowser: true,
      sourceOwner: { kind: 'ssh', connectionId: 'ssh-1' }
    })
    openHttpLink('http://localhost:4000/b', {
      forceSystemBrowser: true,
      backgroundSystemBrowser: true,
      worktreeId: 'wt-1',
      sourceOwner: { kind: 'runtime', runtimeEnvironmentId: 'env-1' }
    })

    await vi.waitFor(() => {
      expect(openSshLoopbackInSystemBrowser).toHaveBeenCalledWith(
        'http://localhost:3000/a',
        'ssh-1',
        { background: true }
      )
      expect(openServerLoopbackInSystemBrowser).toHaveBeenCalledWith(
        'http://localhost:4000/b',
        'env-1',
        'wt-1',
        undefined,
        { background: true }
      )
    })
  })
})
