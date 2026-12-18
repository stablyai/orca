import { afterEach, describe, expect, it, vi } from 'vitest'
import * as gitBash from '../../pty/shell-startup/git-bash'
import {
  BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY,
  BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY,
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY
} from '../../../shared/browser/runtime/browser-runtime-capabilities'
import { DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '../../../shared/mcp-servers/mcp-servers'
import { GOOGLE_CONNECT_RUNTIME_CAPABILITY } from '../../../shared/google/google-connect-types'
import { ORCA_ACCOUNT_SERVER_SIGN_IN_RUNTIME_CAPABILITY } from '../../../shared/orca-account-runtime-capabilities'
import { REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY } from '../../../shared/remote-runtime/protocol/host-runtime-capabilities'
import { installGoogleConnect } from '../../google/google-connect-slot'
import { installOrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in-slot'
import { setRuntimeBrowserCommandsFactory } from '../browser/installation/runtime-browser-commands-factory'
import { setRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'
import { setDesktopBrowserBridgeHostEnabled } from '../desktop-browser-bridge/desktop-browser-bridge-registry'
import { OrcaRuntimeService } from '../orca-runtime'

const savedEnv = {
  ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL: process.env.ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL
}

const originalPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  gitBash.setGitBashAvailabilityCacheForTests(null)
  vi.restoreAllMocks()
  setRuntimeBrowserCommandsFactory(null)
  setRuntimeDesktopSurface(null)
  installOrcaServerSignIn(null)
  installGoogleConnect(null)
  setDesktopBrowserBridgeHostEnabled(false)
  if (savedEnv.ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL === undefined) {
    delete process.env.ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL
  } else {
    process.env.ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL =
      savedEnv.ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL
  }
})

describe('OrcaRuntimeWithGetStatus capability cache', () => {
  it('reuses cached capabilities when unchanged and matches a fresh runtime across capability toggles', () => {
    const runtime = new OrcaRuntimeService(null)

    const assertMatchesFresh = () => {
      const fresh = new OrcaRuntimeService(null)
      expect(runtime.getStatus().capabilities).toEqual(fresh.getStatus().capabilities)
    }

    const first = runtime.getStatus().capabilities
    const second = runtime.getStatus().capabilities
    expect(second).toBe(first)
    expect(Object.isFrozen(first)).toBe(true)
    expect(first).toContain(MCP_SERVERS_RUNTIME_CAPABILITY)
    assertMatchesFresh()

    process.env.ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL = '1'
    expect(runtime.getStatus().capabilities).not.toContain(REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY)
    assertMatchesFresh()

    setDesktopBrowserBridgeHostEnabled(true)
    expect(runtime.getStatus().capabilities).toContain(DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY)
    assertMatchesFresh()

    setRuntimeBrowserCommandsFactory(
      () => {
        const proxy = new Proxy(
          {},
          { get: (_target, prop) => (prop === 'then' ? undefined : () => {}) }
        )
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only capability flags are queried via getStatus().
        return proxy as never
      },
      {
        headless: true,
        supportsEngineCapability: (cap) => cap === BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY
      }
    )
    expect(runtime.getStatus().capabilities).toContain(BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY)
    assertMatchesFresh()

    installOrcaServerSignIn(() => Promise.reject(new Error('unused')))
    expect(runtime.getStatus().capabilities).toContain(
      ORCA_ACCOUNT_SERVER_SIGN_IN_RUNTIME_CAPABILITY
    )
    assertMatchesFresh()

    installGoogleConnect(() => Promise.reject(new Error('unused')))
    expect(runtime.getStatus().capabilities).toContain(GOOGLE_CONNECT_RUNTIME_CAPABILITY)
    assertMatchesFresh()
  })

  it('drops the client profile-switch capability when client pages only take the Default profile', () => {
    const proxy = new Proxy(
      {},
      { get: (_target, prop) => (prop === 'then' ? undefined : () => {}) }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only capability flags are queried via getStatus().
    const commands = proxy as never
    const runtime = new OrcaRuntimeService(null)

    // A plain desktop can host pages in any of its own profiles, so it still advertises the switch.
    setRuntimeBrowserCommandsFactory(() => commands, { clientHosting: true })
    expect(runtime.getStatus().capabilities).toContain(
      BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY
    )

    // orcad lists its engine's profiles but refuses every non-Default one for a desktop-hosted page.
    setRuntimeBrowserCommandsFactory(() => commands, {
      headless: true,
      clientHostingWithoutEngine: true,
      limitsClientPagesToDefaultProfile: true
    })
    const status = runtime.getStatus()
    expect(status.capabilities).toContain('browser.clientHost.v1')
    expect(status.capabilities).toContain(BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY)
    expect(status.capabilities).not.toContain(BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY)
    expect(new OrcaRuntimeService(null).getStatus().capabilities).toEqual(status.capabilities)

    // The engine can still be starting when status is read; client hosting stays static, so the switch must too.
    setRuntimeBrowserCommandsFactory(() => commands, {
      headless: true,
      clientHostingWithoutEngine: true,
      limitsClientPagesToDefaultProfile: true,
      isAvailable: () => false
    })
    const starting = runtime.getStatus()
    expect(starting.capabilities).toContain('browser.clientHost.v1')
    expect(starting.capabilities).toContain(BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY)
    expect(starting.capabilities).not.toContain(BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY)
  })

  it('reports powershell.exe and gitBashAvailable=false on Windows when saved git-bash is missing', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    gitBash.setGitBashAvailabilityCacheForTests(false)
    const store = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getStatus() only reads terminalWindowsShell and floatingTerminalEnabled from getSettings().
      getSettings: () => ({ terminalWindowsShell: 'git-bash' }) as never
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getStatus() only calls store.getSettings() on the injected RuntimeStore.
    const runtime = new OrcaRuntimeService(store as never)

    const status = runtime.getStatus()
    expect(status.terminalWindowsShell).toBe('powershell.exe')
    expect(status.gitBashAvailable).toBe(false)
  })

  it('gates browser.floating-workspace.v1 on floatingTerminalEnabled for renderer-backed hosts', () => {
    setRuntimeDesktopSurface({
      showNotification: () => false,
      hasWindow: (id) => id === 1,
      hasLiveRenderer: (id) => id === 1,
      sendToWindow: () => true,
      requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
    })
    let floatingTerminalEnabled = false
    const store = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getStatus() only reads terminalWindowsShell and floatingTerminalEnabled from getSettings().
      getSettings: () => ({ floatingTerminalEnabled }) as never
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getStatus() only calls store.getSettings() on the injected RuntimeStore.
    const runtime = new OrcaRuntimeService(store as never)
    runtime.attachWindow(1)

    expect(runtime.getStatus().capabilities).not.toContain(
      BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY
    )
    floatingTerminalEnabled = true
    expect(runtime.getStatus().capabilities).toContain(
      BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY
    )
  })

  it('advertises browser.tab-create-group-split.v1 statically by host kind without flipping on engine health', () => {
    const proxy = new Proxy(
      {},
      { get: (_target, prop) => (prop === 'then' ? undefined : () => {}) }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only capability flags are queried via getStatus().
    const commands = proxy as never
    const runtime = new OrcaRuntimeService(null)

    expect(runtime.getStatus().capabilities).not.toContain(
      BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY
    )

    // orcad (headless provider) does not advertise groupSplit whether its engine is up or down.
    let engineAvailable = true
    setRuntimeBrowserCommandsFactory(() => commands, {
      headless: true,
      clientHostingWithoutEngine: true,
      isAvailable: () => engineAvailable
    })
    expect(runtime.getStatus().capabilities).not.toContain(
      BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY
    )

    engineAvailable = false
    expect(runtime.getStatus().capabilities).not.toContain(
      BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY
    )

    // Desktop without an open window only serves desktop-hosted pages through serveBrowserTabs.
    setRuntimeBrowserCommandsFactory(() => commands, { clientHosting: true })
    expect(runtime.getStatus().capabilities).toContain(
      BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY
    )
    expect(new OrcaRuntimeService(null).getStatus().capabilities).toEqual(
      runtime.getStatus().capabilities
    )

    // Headless Electron offscreen runtime writes both server and client tabs through serveBrowserTabs.
    setRuntimeBrowserCommandsFactory(null)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getStatus() only checks presence of offscreenBrowserBackend.
    runtime.setOffscreenBrowserBackend({} as never)
    expect(runtime.getStatus().capabilities).toContain(
      BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY
    )

    // Windowed desktop runtime honors groupSplit in the renderer and for client-hosted pages.
    runtime.setOffscreenBrowserBackend(null)
    setRuntimeDesktopSurface({
      showNotification: () => false,
      hasWindow: (id) => id === 1,
      hasLiveRenderer: (id) => id === 1,
      sendToWindow: () => true,
      requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
    })
    runtime.attachWindow(1)
    expect(runtime.getStatus().capabilities).toContain(
      BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY
    )
  })
})

it('shares a lazy update service and advertises only supported host owners', () => {
  const runtime = new OrcaRuntimeService(null)
  expect(runtime.agentCliAutoUpdate()).toBe(runtime.agentCliAutoUpdate())
  const advertised = () => runtime.getStatus().capabilities?.includes('agent-cli-auto-update.v1')
  try {
    vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'main')
    for (const platform of ['win32', 'linux', 'darwin']) {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
      expect(advertised()).toBe(platform !== 'win32')
    }
    vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'backend')
    expect(advertised()).toBe(false)
  } finally {
    vi.unstubAllEnvs()
  }
})
