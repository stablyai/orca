import { afterEach, describe, expect, it } from 'vitest'
import { BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY } from '../../../shared/browser/runtime/browser-runtime-capabilities'
import { DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '../../../shared/mcp-servers/mcp-servers'
import { GOOGLE_CONNECT_RUNTIME_CAPABILITY } from '../../../shared/google/google-connect-types'
import { ORCA_ACCOUNT_SERVER_SIGN_IN_RUNTIME_CAPABILITY } from '../../../shared/orca-account-runtime-capabilities'
import { REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY } from '../../../shared/remote-runtime/protocol/host-runtime-capabilities'
import { installGoogleConnect } from '../../google/google-connect-slot'
import { installOrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in-slot'
import { setRuntimeBrowserCommandsFactory } from '../browser/installation/runtime-browser-commands-factory'
import { setDesktopBrowserBridgeHostEnabled } from '../desktop-browser-bridge/desktop-browser-bridge-registry'
import { OrcaRuntimeService } from '../orca-runtime'

const savedEnv = {
  ORCA_MCP_SERVERS: process.env.ORCA_MCP_SERVERS,
  ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL: process.env.ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL
}

afterEach(() => {
  setRuntimeBrowserCommandsFactory(null)
  installOrcaServerSignIn(null)
  installGoogleConnect(null)
  setDesktopBrowserBridgeHostEnabled(false)
  if (savedEnv.ORCA_MCP_SERVERS === undefined) {
    delete process.env.ORCA_MCP_SERVERS
  } else {
    process.env.ORCA_MCP_SERVERS = savedEnv.ORCA_MCP_SERVERS
  }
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
    assertMatchesFresh()

    process.env.ORCA_MCP_SERVERS = '1'
    expect(runtime.getStatus().capabilities).toContain(MCP_SERVERS_RUNTIME_CAPABILITY)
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
})
