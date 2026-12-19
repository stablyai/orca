import { describe, expect, it } from 'vitest'
import {
  externalChromiumAgentBrowserEnvironment,
  parseChromiumCdpEndpoint
} from './external-chromium-agent-browser-environment'

describe('external Chromium environment', () => {
  it('pins the authorized endpoint and excludes settings that target another browser', () => {
    const endpoint = 'wss://browser.example/opaque'
    const environment = externalChromiumAgentBrowserEnvironment({
      inheritedEnv: {
        AGENT_BROWSER_CDP: 'ws://localhost:9000',
        AGENT_BROWSER_AUTO_CONNECT: '1',
        AGENT_BROWSER_PROFILE: '/private/other-browser',
        ORCA_BROWSER_CDP_URL: endpoint,
        AGENT_BROWSER_SOCKET_DIR: '/tmp/orca-test-sockets'
      },
      launch: { provider: 'chromium', cdpEndpoint: endpoint },
      profilePath: '/tmp/orca-artifacts',
      sessionName: 'orca-test',
      configPath: '/tmp/orca-config.json'
    })

    expect(environment).toEqual({
      AGENT_BROWSER_CDP: endpoint,
      AGENT_BROWSER_NO_VERSION_CHECK: '1',
      AGENT_BROWSER_PIN_TAB: '1',
      AGENT_BROWSER_SOCKET_DIR: '/tmp/orca-test-sockets',
      AGENT_BROWSER_IDLE_TIMEOUT_MS: '0',
      AGENT_BROWSER_SESSION: 'orca-test',
      AGENT_BROWSER_CONFIG: '/tmp/orca-config.json'
    })
  })

  it('accepts loopback discovery and WSS endpoints without changing bearer paths', () => {
    for (const url of ['http://127.0.0.1:9222/', 'wss://browser.example/session?token=a%2Bb']) {
      expect(parseChromiumCdpEndpoint(url)?.href).toBe(url)
    }
    expect(parseChromiumCdpEndpoint('file:///tmp/chrome')).toBeNull()
    expect(parseChromiumCdpEndpoint('wss://user:secret@browser.example/')).toBeNull()
  })
})
